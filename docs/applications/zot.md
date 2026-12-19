---
title: "Zot OCI Registry"
description: "CNCF OCI-compliant container registry with pull-through caching and CVE scanning"
---

# Zot OCI Registry

Zot is a CNCF incubating, OCI-native container registry. It serves as the cluster's private image registry and pull-through cache for all major upstream registries.

## Overview

| Property | Value |
|----------|-------|
| **Namespace** | `zot` |
| **Chart** | `zot/zot` v0.2.2 (as of 2026-12-19, verified against the cluster; Renovate PR #1318, which only changed the ServiceMonitor) |
| **Image** | `ghcr.io/project-zot/zot:v2.1.24` (linux/arm64/v8) |
| **ArgoCD App** | `zot` (project: `infrastructure`, wave: `-2`) |
| **UI / API URL** | `https://registry.k8s.n37.ca` |
| **Storage** | 50Gi iSCSI PVC (`synology-iscsi-delete`) |
| **Auth** | htpasswd via SealedSecret (`zot-htpasswd`) — two users, `admin` and `puller`; anonymous reads enabled (PR #595) |

## Purpose

Zot provides two primary capabilities:

1. **Pull-through cache** — On first `docker pull`, Zot fetches the image from the upstream registry (Docker Hub, GHCR, quay.io, registry.k8s.io) and caches it locally. Subsequent pulls are served directly from Zot, reducing external bandwidth and improving reliability.

2. **Private registry** — Store and serve your own images (`docker push registry.k8s.n37.ca/myapp:v1.0`).

Additional features enabled in this cluster:

- **CVE scanning** — Built-in Trivy integration, DB updated every 2 hours
- **Web UI** — Browse repositories and vulnerability reports at `https://registry.k8s.n37.ca`
- **Prometheus metrics** — Scraped via ServiceMonitor at `/metrics`
- **Storage scrub** — Integrity check runs every 24 hours

:::warning No platform filtering in v2.1.16 (not re-tested since)
Recorded on v2.1.16; the cluster now runs v2.1.24 and the sync config still has no `platforms` key. Zot v2.1.16 does **not** support platform/architecture filtering in the sync `Content` struct. The `platforms` key does not exist in this version — using it causes Zot to exit at startup with `"invalid keys: platforms"` → CrashLoopBackOff.

All multi-arch variants of an image are downloaded on first pull (~41 seconds for `nginx:latest` = 12+ platforms). This is a known limitation. Accept the first-pull latency or increase upstream proxy timeouts. Platform filtering is expected to be added in a future Zot release.
:::

## Upstream Registries (Pull-Through)

| Upstream | Pull prefix |
|----------|-------------|
| Docker Hub | `registry.k8s.n37.ca/library/<image>` |
| GitHub Container Registry | `registry.k8s.n37.ca/<owner>/<image>` |
| Quay.io | `registry.k8s.n37.ca/<owner>/<image>` |
| registry.k8s.io | `registry.k8s.n37.ca/<path>` |

Pull-through is **on-demand** — Zot only fetches an image when a client requests it for the first time.

## Quick Start

### Login

Login is only required for **push** operations. Anonymous pulls are enabled cluster-wide (no credentials needed for image pulls).

```bash
# Only needed to push images:
docker login registry.k8s.n37.ca
# Username: admin
# Password: (from zot-htpasswd SealedSecret)
```

### Pull an Image via Pull-Through Cache

```bash
# Docker Hub image (nginx)
docker pull registry.k8s.n37.ca/library/nginx:latest

# GHCR image
docker pull registry.k8s.n37.ca/project-zot/zot:v2.1.16

# Kubernetes registry
docker pull registry.k8s.n37.ca/pause:3.10
```

:::tip First Pull
The first pull of any image triggers an on-demand sync from the upstream registry. Since platform filtering is not available in v2.1.16, all platform variants are downloaded (~41 seconds for multi-arch images like `nginx:latest`). Every subsequent pull is instant from the local cache.
:::

### Push a Private Image

```bash
# Tag your local image
docker tag myapp:latest registry.k8s.n37.ca/myapp:latest

# Push to Zot
docker push registry.k8s.n37.ca/myapp:latest
```

### Pull a Private Image in Kubernetes

Add the registry to your Pod spec:

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: myapp
spec:
  containers:
    - name: myapp
      image: registry.k8s.n37.ca/myapp:latest
```

:::tip No imagePullSecret required for pulls
As of PR #595, Zot has anonymous read access enabled (`accessControl.repositories["**"].anonymousPolicy: ["read"]`). Cluster pods can pull any image from `registry.k8s.n37.ca` without credentials. Just reference the image directly:

```yaml
spec:
  containers:
    - name: myapp
      image: registry.k8s.n37.ca/myapp:latest
```

`imagePullSecrets` are only needed when pulling from a registry that requires authentication — for example, if anonymous reads were disabled or when pulling from private repositories. Gatekeeper's `allowed-repos` constraint already includes `registry.k8s.n37.ca`.
:::

### Two accounts: `admin` and `puller`

Until 2026-10-29 there was exactly **one** account — `admin`, with
`read/create/update/delete` on every repository. And
`lifeonabike-registry-creds`, mounted into the **public-facing blog pod**, *was*
that account.

A compromise of the most exposed pod in the cluster therefore yielded the
ability to replace or delete any image other workloads pull. That is a
supply-chain foothold, not a registry-hygiene nit.

PR #1092 added a read-only user and moved the web pod onto it:

```json
"accessControl": {
  "repositories": { "**": { "defaultPolicy": ["read"], "anonymousPolicy": ["read"] } },
  "adminPolicy":  { "users": ["admin"], "actions": ["read","create","update","delete"] }
}
```

| Account | Rights | Used by |
|---|---|---|
| `admin` | read, create, update, delete | the Argo build pipeline (it genuinely needs to push) |
| `puller` | read only, via `defaultPolicy` | `lifeonabike` web pod (`zot-puller-creds`) |
| *anonymous* | read | every pod pulling through the cache without credentials |

`defaultPolicy` is zot's *"authenticated but matching no user-specific policy"*
tier, which is exactly what a pull-only consumer needs. The admin SealedSecret is
no longer applied to the `lifeonabike` namespace at all.

Verified behaviourally after rollout:

| Check | Result |
|---|---|
| anonymous read `/v2/_catalog` | 200 |
| `puller` read a private manifest | 200 |
| `puller` with a wrong password | 401 |
| `puller` POST `blobs/uploads/` | **403** |
| `puller` DELETE a real manifest | **403** |
| `admin` read / push | 200 / 202 |

:::danger Repository pattern matching: the LONGEST match wins
When several `repositories` patterns match a path, zot applies the **most
specific** one — it does not merge them. So adding `lifeonabike/**` would
*override* the `**` entry and silently drop whatever `anonymousPolicy` the broad
pattern was providing.

That is why there is deliberately **no** per-repository pattern here, even
though scoping the private repos tighter looks appealing. The `**`
`anonymousPolicy: ["read"]` is the safety net that makes this change incapable of
breaking a pull.
:::

:::note Closing anonymous read is blocked on flink-demo
`anonymousPolicy: ["read"]` is deliberately unchanged. Every pod in the cluster
pulls through `registry.k8s.n37.ca` without credentials, so closing it is an
`imagePullSecret` rollout across every consumer, not a config edit.

The specific blocker: the `flink-demo` FlinkDeployments have **no
`imagePullSecrets` in their podTemplates**, so they would `ImagePullBackOff` the
moment the registry is closed.
:::

:::tip The htpasswd file had no trailing newline
Appending a user with `htpasswd -bB` concatenated the new entry onto the `admin`
line and produced a corrupt three-field record — which `awk -F:` still displayed
as a single valid-looking user. Normalise first, then verify:

```bash
{ cat htpasswd.orig; echo; } > htpasswd.new
htpasswd -bB htpasswd.new puller "$PW"
awk -F: '{print NF}' htpasswd.new    # every line must print 2
```

:::

### Use as a Pull-Through Cache in Kubernetes Deployments

Replace upstream image references with the Zot prefix:

```yaml
# Before (pulls from Docker Hub directly)
image: nginx:1.27

# After (pulls from Zot cache → Docker Hub on first miss)
image: registry.k8s.n37.ca/library/nginx:1.27
```

This is particularly useful for:

- **Air-gap resilience** — If Docker Hub is temporarily unavailable, cached images still serve
- **Pull rate limits** — Docker Hub enforces pull limits for anonymous/free accounts. Zot's cache avoids repeated upstream pulls
- **Speed** — LAN-speed pulls from the Pi cluster's local NAS vs internet downloads

## Cluster Workloads Using Zot

:::warning On-demand sync never refreshes a cached tag
Zot's on-demand sync fetches an image the first time it is asked for and then serves its own copy. For a mutable tag such as `:latest` that copy is never refreshed: `bitnami/kubectl:latest` stayed at its first pull while Docker Hub rebuilt it, and by 2026-12 it carried 20 critical CVEs. The three CronWorkflows and the CronJob that used it moved to the pinned `docker.io/alpine/k8s:1.37.4` (homelab #1339). Pull only pinned tags through the cache, so Renovate can move them.
:::

As of 2026-12-19, these running workloads pull through Zot (pull-through cache) or from it (images built in the cluster):

| Workload | Original Registry | Zot Path |
|----------|------------------|----------|
| `flink-demo` (JobManager, TaskManager) | built in-cluster (Kaniko) | `registry.k8s.n37.ca/flink-demo:2.0.1` |
| `lifeonabike` web | built in-cluster (Kaniko) | `registry.k8s.n37.ca/lifeonabike/lifeonabike.ca:latest` |
| `lifeonabike-agent` | built in-cluster (Kaniko) | `registry.k8s.n37.ca/lifeonabike/lifeonabike-agent:latest` |
| `external-dns-cloudflare` Deployment | `registry.k8s.io/external-dns/external-dns:v0.24.0` | `registry.k8s.n37.ca/external-dns/external-dns:v0.24.0` |
| `external-dns-unifi` Deployment | `registry.k8s.io/external-dns/external-dns:v0.24.0` | `registry.k8s.n37.ca/external-dns/external-dns:v0.24.0` |
| `external-dns-unifi-webhook` Deployment | `ghcr.io/kashalls/external-dns-unifi-webhook:v0.9.0` | `registry.k8s.n37.ca/kashalls/external-dns-unifi-webhook:v0.9.0` |

:::note Image path format
Zot's on-demand sync uses a flat path — drop the upstream registry hostname.

**Each upstream is scoped to specific prefixes** (since 2026-10-27, homelab PR #1079). Zot
does *not* ask every upstream about every repository. A path whose top-level namespace is not
listed for any upstream is treated as **local-only**, which is what makes this registry usable
as a push target as well as a cache:

| Upstream | Synced prefixes |
|---|---|
| Docker Hub | `library/**`, `alpine/**`, `bitnami/**` |
| GHCR | `kashalls/**` |
| Quay.io | `prometheus/**`, `prometheus-operator/**`, `argoproj/**` |
| registry.k8s.io | `external-dns/**`, `sig-storage/**`, `ingress-nginx/**` |

Adding a new pull-through image means adding its prefix. A missing prefix surfaces as a clean
404 on pull. The previous blanket `"prefix": "**"` failed far more confusingly — see the
warning in the config section below.

Helm chart-managed images (argocd, loki, grafana, etc.) pull directly from their upstreams. Routing Helm chart images through Zot requires per-chart registry override values — a separate effort.
:::

## Web UI

Browse available images and CVE scan results at `https://registry.k8s.n37.ca`:

- **Home** — Lists all cached repositories
- **Repository view** — Tags, manifest digests, layer sizes
- **CVE tab** — Trivy vulnerability report per tag (refreshes every 2h)

## CVE Scanning

Zot downloads the Trivy CVE database on startup (~850 MB) and refreshes it every 2 hours. Any image stored in Zot is automatically scanned.

Query scan results via the Zot API:

```bash
# List CVEs for an image
curl -u admin:<password> \
  "https://registry.k8s.n37.ca/v2/_zot/ext/search?query={CVEListForImage(image:\"library/nginx:latest\"){Tag,CVEList{Id,Severity,Title}}}" \
  | jq .
```

Or use the web UI's CVE tab for a human-readable view.

## Configuration

**Manifests location:** `manifests/base/zot/`

Key files:

| File | Purpose |
|------|---------|
| `values.yaml` | Helm values (image, storage, config.json, ingress) |
| `zot-htpasswd-sealed.yaml` | SealedSecret for htpasswd auth |
| `kustomization.yaml` | Kustomize entry point for SealedSecret |

The full Zot `config.json` is embedded in `values.yaml` under `configFiles`. Key sections:

```json
{
  "storage": {
    "rootDirectory": "/var/lib/registry",
    "gc": true,
    "gcDelay": "1h",
    "gcInterval": "24h"
  },
  "extensions": {
    "sync": {
      "enable": true,
      "registries": [
        {
          "urls": ["https://registry-1.docker.io"],
          "onDemand": true,
          "content": [
            {"prefix": "library/**"},
            {"prefix": "alpine/**"},
            {"prefix": "bitnami/**"}
          ]
        }
      ]
    }
  }
  // Note: "platforms" key is NOT supported and causes startup failure.
}
```

:::danger Never use `"prefix": "**"` here
This registry is both a pull-through cache **and** the push target for in-cluster builds
(`lifeonabike/`, `flink-demo/`). With a blanket `**`, a lookup for one of *our own* repos
fans out to every upstream. On a push the client HEADs the manifest first; Zot misses
locally, attempts on-demand sync, every upstream fails (`unauthorized` / `repository does
not exist`), and Zot answers **503 rather than 404** — which kaniko treats as fatal:

```text
error pushing image: ... HEAD .../manifests/<sha>:
unexpected status code 503 Service Unavailable
```

That silently broke the lifeonabike publish pipeline from 2026-10-11 until 2026-10-27, and
only surfaced when something finally merged. Fixed in homelab PR #1079 by scoping each
upstream to the namespaces actually mirrored.
:::

## Resource Usage

| Component | CPU Request | CPU Limit | Memory Request | Memory Limit |
|-----------|-------------|-----------|----------------|--------------|
| zot | 50m | 1000m | 256Mi | 2Gi |

Memory limit is set to 2Gi (Gatekeeper's maximum) to accommodate the Trivy CVE database (~1.5Gi on first load).

## Troubleshooting

### First Pull Is Slow

Expected — Zot downloads all platform variants of the image on first pull (v2.1.16 has no platform filtering). For `nginx:latest` this is ~41 seconds. Subsequent pulls are instant from the local cache.

### 504 Gateway Timeout on Pull

`registry.k8s.n37.ca` is served by the [LAN gateway](./lan-gateway.md). `zot` is not ambient, so the gateway connects straight to the pod on port 5000. Check that the zot NetworkPolicy admits `istio-system` there:

```bash
kubectl get networkpolicy -n zot -o yaml | grep -B3 -A8 "istio-system"
```

### Check Sync Status

```bash
# Watch Zot logs during a pull
kubectl logs -f zot-0 -n zot | grep -E "sync|Copy|HTTP API"
```

### Registry API Health

```bash
# Unauthenticated health check
curl https://registry.k8s.n37.ca/v2/

# Authenticated catalog (lists all repos)
curl -u admin:<password> https://registry.k8s.n37.ca/v2/_catalog | jq .
```

### Storage Usage

```bash
# Check PVC usage
kubectl exec -n zot zot-0 -- df -h /var/lib/registry
```

### Pod Restart After Config Change

Zot is a StatefulSet with a RWO iSCSI PVC (`synology-iscsi-delete`). Only one node can mount it at a time. If the pod is rescheduled to a different node, it may take 30–60s for the iSCSI session to transfer. Use `Recreate` strategy (already configured) — never `RollingUpdate` with RWO volumes.

## References

- [Zot Documentation](https://zotregistry.dev/v2.1.16/)
- [Zot GitHub](https://github.com/project-zot/zot)
- [CNCF Project Page](https://www.cncf.io/projects/zot/)

---

**Last Updated:** 2026-12-19
