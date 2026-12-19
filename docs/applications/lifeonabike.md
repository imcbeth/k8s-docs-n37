---
sidebar_position: 25
title: "lifeonabike.ca"
description: "Web application deployment with automated CI/CD build pipeline"
---

# lifeonabike.ca

The `lifeonabike` namespace hosts the web application at `lifeonabike.ca`, a Cloudflare Tunnel for external access, and integrates with the Argo Events + Argo Workflows CI/CD pipeline for automated builds on GitHub push.

## Overview

| Property | Value |
|----------|-------|
| **Namespace** | `lifeonabike` |
| **ArgoCD App** | `lifeonabike` |
| **Sync Wave** | 5 |
| **Public URL** | `https://lifeonabike.ca`, `https://www.lifeonabike.ca` |
| **Build Webhook** | `https://build-webhook.n37.ca` |
| **Source Repo** | `github.com/imcbeth/lifeonabike.ca` (private) |
| **Registry** | `registry.k8s.n37.ca/lifeonabike/lifeonabike.ca` (Zot) |

## Components

| Resource | Kind | Description |
|----------|------|-------------|
| `web` | Deployment | Web application (image from Zot registry) |
| `web` | Service | ClusterIP port 80 → pod port 8080 (nginx non-root) |
| `web` | HTTPRoute | LAN path for `lifeonabike.ca` / `www` on the [LAN gateway](./lan-gateway.md) (route and certificate live in `manifests/base/istio-gateway/`) |
| `agent` | Deployment | Publishing agent: watches Strava, collects photos from the NAS inbox, opens PRs on the site repo, posts SRE alerts to Alertmanager (1 replica; state on the `lifeonabike-agent-data` PVC, photos on the `lifeonabike-inbox` NFS volume) |
| `cloudflared` | Deployment | Cloudflare Tunnel (2 replicas, `cloudflare/cloudflared:2026.12.2`) |
| `cloudflared-config` | ConfigMap | Tunnel routing rules |
| `tunnel-credentials` | SealedSecret | Tunnel auth credentials |
| `zot-puller-creds` | SealedSecret | Zot **read-only** pull credentials for the web Deployment (PR #1092 — replaced `lifeonabike-registry-creds`, which was the registry `admin` account) |
| `lifeonabike-ca-tls` | Certificate | Let's Encrypt cert (apex + www SAN) |

## Cloudflare Tunnel

The Cloudflare Tunnel replaces a public LoadBalancer for external traffic. Two `cloudflared` pods run in the namespace and maintain outbound connections to Cloudflare's edge network.

### Routing

| Hostname | Destination |
|----------|-------------|
| `lifeonabike.ca` | `web.lifeonabike.svc.cluster.local:80` |
| `www.lifeonabike.ca` | `web.lifeonabike.svc.cluster.local:80` |
| `build-webhook.n37.ca` | `lifeonabike-github-eventsource-svc.argo-events.svc.cluster.local:12000` |

The tunnel routes `build-webhook.n37.ca` to the Argo Events webhook port — this is how GitHub push events from `imcbeth/lifeonabike.ca` reach the cluster without any public IP or ingress-nginx rule.

### Credentials

The tunnel credentials JSON is stored as a SealedSecret named `tunnel-credentials`. To rotate:

```bash
# Seal new credentials (obtain JSON from Cloudflare dashboard)
kubectl create secret generic tunnel-credentials \
  --from-file=credentials.json=<path-to-json> \
  -n lifeonabike --dry-run=client -o yaml | \
  kubeseal --cert <(kubectl get secret -n kube-system \
    -l sealedsecrets.bitnami.com/sealed-secrets-key=active \
    -o jsonpath='{.items[0].data.tls\.crt}' | base64 -d) \
  --format yaml > manifests/base/lifeonabike/tunnel-credentials-sealed.yaml
```

## CI/CD Build Pipeline

Every push to the `main` branch of `github.com/imcbeth/lifeonabike.ca` triggers an automated build:

```
GitHub push (main) ──► build-webhook.n37.ca (Cloudflare Tunnel)
  ──► Argo Events EventSource (port 12000)
    ──► EventBus (NATS JetStream)
      ──► Sensor (lifeonabike-build)
        ──► WorkflowTemplate (lifeonabike-build) in argo-workflows ns
          ├── Step 1: git-clone  (alpine/git, captures SHA)
          ├── Step 2: kaniko-build  (builds + pushes to Zot)
          └── Step 3: rollout-restart  (kubectl, triggers new pod pull)
```

### WorkflowTemplate

**Namespace:** `argo-workflows`
**Name:** `lifeonabike-build`

#### Step 1: git-clone

Uses `alpine/git:v2.56.1` to shallow-clone `imcbeth/lifeonabike.ca` using a GitHub PAT (`github-clone-token` SealedSecret). Writes the short git SHA to `/tmp/sha` for downstream tagging.

#### Step 2: kaniko-build

Builds the Docker image and pushes **only** the sha tag:

```
zot.zot.svc.cluster.local:5000/lifeonabike/lifeonabike.ca:<git-sha>
```

`:latest` moves only after the scan passes (steps 3 and 4).

Uses `--insecure` because Kaniko pushes to the **in-cluster Zot ClusterIP** over HTTP (port 5000). See [in-cluster registry gotcha](#in-cluster-zot-push-over-http) below.

#### Step 3: scan (image gate)

`image-gate/scan` (trivy 0.77.0, client mode against the in-cluster trivy-server) prints HIGH and
CRITICAL findings and fails the workflow on any CRITICAL that has a fixed version. See
[Argo Workflows: Image gate](./argo-workflows.md#image-gate).

#### Step 4: promote

`image-gate/promote` (`crane tag`) retags the scanned `<git-sha>` as `:latest`. If the scan failed,
`:latest` stays on the previous image.

#### Step 5: rollout-restart

Uses `alpine/k8s:1.37.3` to run:

```bash
kubectl rollout restart deployment/web -n lifeonabike
```

This causes the `web` Deployment to pull the new `:latest` image.

### Manual Trigger

```bash
argo submit --from workflowtemplate/lifeonabike-build \
  -n argo-workflows \
  -p revision=main
```

### Required Secrets (one-time setup)

```bash
# GitHub PAT for cloning the private repo
kubectl create secret generic github-clone-token \
  --from-literal=token=<github-pat> \
  -n argo-workflows

# Zot registry credentials for Kaniko push
kubectl create secret docker-registry lifeonabike-registry-creds \
  --docker-server=zot.zot.svc.cluster.local:5000 \
  --docker-username=admin \
  --docker-password='<password>' \
  -n argo-workflows

# Same credentials needed in lifeonabike ns for web Deployment pull
kubectl create secret docker-registry lifeonabike-registry-creds \
  --docker-server=registry.k8s.n37.ca \
  --docker-username=admin \
  --docker-password='<password>' \
  -n lifeonabike
```

Both are managed as SealedSecrets in GitOps (`manifests/base/argo-workflows/` and `manifests/base/lifeonabike/`).

### RBAC

| Role | Namespace | Binding | Purpose |
|------|-----------|---------|---------|
| `lifeonabike-workflow-submitter` | `argo-workflows` | `lifeonabike-sensor-sa` (argo-events ns) | Sensor submits workflows |
| `lifeonabike-deployer` | `lifeonabike` | `argo-workflow` SA (argo-workflows ns) | rollout-restart step |

## Gotchas

### In-Cluster Zot Push Over HTTP

**Problem:** Kaniko cannot push to `registry.k8s.n37.ca` (the MetalLB LoadBalancer IP) via HTTPS from within the cluster. Pod-level routing to MetalLB VIPs is broken in-cluster on this setup.

**Symptom:** Kaniko push fails with TLS handshake errors or connection refused.

**Fix:** Use the Zot ClusterIP service directly:

```
zot.zot.svc.cluster.local:5000
```

Pass `--insecure` and `--insecure-pull` to Kaniko. Kubelet image pulls happen at the **node level** (not inside pods), so they still use `registry.k8s.n37.ca` over HTTPS and are unaffected.

### Workflow pods and the Istio ambient mesh

The WorkflowTemplates set `ambient.istio.io/redirection: disabled` in `podMetadata.annotations`,
with comments saying it bypasses ztunnel. **It does not** (found 2026-11-21): istio-cni writes that
annotation itself as status, so setting it does nothing, and the build pods are meshed (ztunnel logs
"inpod::statemanager pod received, starting proxy" for them). Their calls to non-mesh destinations
(Zot over HTTP, GitHub, the API server) are passthrough and work regardless. Calls to meshed services
go over HBONE with identity `spiffe://cluster.local/ns/argo-workflows/sa/argo-workflow`, which the
destination must admit (NetworkPolicy on 15008, AuthorizationPolicy by principal), as trivy-server
now does for the image-gate scan. To really opt a pod out, label it `istio.io/dataplane-mode: none`.

### git-crypt Filename Rule

Git-crypt is configured to encrypt any file matching `*secret*`. SealedSecret files must use the `*-sealed.yaml` naming convention to avoid being double-encrypted (git-crypt + SealedSecrets) and to avoid yamllint failures (base64 values in git-crypt-encrypted files fail linting).

## Networking

The namespace default-denies both directions as of 2026-10-29 (PR #1087). It was
the **last workload namespace without a policy**, and the only one with a
genuinely public ingress.

Three policies rather than one — a single namespace-wide policy would have to
grant the union of both workloads' needs, handing the public-facing nginx pod
the internet egress that only cloudflared requires:

| Policy | Selects | Allows |
|---|---|---|
| `lifeonabike-default-deny` | all pods | DNS egress only |
| `lifeonabike-web` | `app.kubernetes.io/name: lifeonabike-web` | ingress **:8080** from istio-system (LAN gateway), cloudflared, uptime-kuma, blackbox-exporter |
| `lifeonabike-cloudflared` | `app.kubernetes.io/name: cloudflared` | egress to the Cloudflare edge (**7844** UDP/TCP, 443, RFC1918 excluded), `web`:8080, `argo-events`:**12000** |

:::danger Four callers reach `web`, and two are easy to miss

- **LAN gateway** (`istio-system`) — the LAN path for `lifeonabike.ca` / `www`
  (ingress-nginx until 2026-11-15).
- **cloudflared** — same namespace, proxies to the Service.
- **uptime-kuma** — its `lifeonabike.ca` and `www.lifeonabike.ca` monitors hit
  `http://web.lifeonabike:80` **internally**, not the public URL. See
  `manifests/base/uptime-kuma/monitor-baseline-configmap.yaml`.
- **blackbox-exporter** — the `blackbox-availability-internal` SLO probe, a
  `static_configs` entry in kube-prometheus-stack's `values.yaml`.

Omitting blackbox cost two and a half days of `EndpointDown` at severity
critical while the site served perfectly — see
[the incident writeup](../monitoring/slos.md#the-lifeonabike-outage-2026-10-29).
:::

`lifeonabike` is **not** ambient-meshed, which is why these policies carry none
of the HBONE `:15008` or ztunnel link-local rules the meshed namespaces have.
Enrolling the namespace without adding them first breaks all traffic.

:::note Port mapping
The `web` container runs nginx as a non-root user and binds to **port 8080** (non-privileged). The `web` Service maps **port 80 → targetPort 8080**. The Cloudflare Tunnel connects to the Service at port 80 (`web.lifeonabike.svc.cluster.local:80`), which kube-proxy translates to pod port 8080. The `lifeonabike-web` policy admits the LAN gateway on port **8080** because Envoy resolves backend Services to their pod endpoints (bypassing the Service ClusterIP) and connects directly to the pod; `lifeonabike` is not ambient, so there is no HBONE.
:::

The `istio-system` NetworkPolicy allows the gateway's egress to in-cluster namespaces on all ports.

## TLS Certificate

A `Certificate` resource requests a Let's Encrypt cert covering both apex and www:

| Field | Value |
|-------|-------|
| Secret | `lifeonabike-ca-tls` |
| DNS Names | `lifeonabike.ca`, `www.lifeonabike.ca` |
| Issuer | `letsencrypt-prod` (ClusterIssuer, DNS-01 via Cloudflare) |
| Valid | Apr 18 – Jul 17 2026 |

## Troubleshooting

### Build workflow not triggering on push

1. Check the GitHub webhook delivery log: `https://github.com/imcbeth/lifeonabike.ca/settings/hooks`
2. Verify `build-webhook.n37.ca` resolves and the Cloudflare Tunnel is healthy:

   ```bash
   kubectl get pods -n lifeonabike -l app=cloudflared
   ```

3. Check the EventSource logs:

   ```bash
   kubectl logs -n argo-events -l eventsource-name=lifeonabike-github
   ```

### Kaniko push fails

```bash
# Check workflow logs for the kaniko step
argo logs -n argo-workflows <workflow-name> -c main

# Verify Zot ClusterIP
kubectl get svc -n zot zot
```

### New image not pulled after rollout

The `web` Deployment uses `imagePullPolicy: Always` (or `:latest` tag forces a pull check). If pods are stuck on the old image:

```bash
kubectl rollout status deployment/web -n lifeonabike
kubectl describe pod -n lifeonabike -l app=web | grep -A5 "Events:"
```

## References

- [Cloudflare Tunnel Documentation](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/)
- [Argo Events lifeonabike EventSource](../applications/argo-events.md)
- [Argo Workflows lifeonabike WorkflowTemplate](../applications/argo-workflows.md#lifeonabike-build-pipeline)
- [Zot OCI Registry](../applications/zot.md)

---

**Last Updated:** 2026-12-19
