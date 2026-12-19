---
title: "ArgoCD"
description: "GitOps continuous delivery tool for Kubernetes"
---

# ArgoCD

ArgoCD is a declarative, GitOps continuous delivery tool for Kubernetes that automates application deployment and lifecycle management.

## Overview

- **Namespace:** `argocd`
- **Helm Chart:** `argoproj/argo-cd`
- **Chart Version:** `10.20.12` (Argo CD v3.6.6; as of 2026-12-19, verified against the cluster; Renovate PR #1311). Since 10.20.0 the repo-server and Redis pods do not mount a service-account token (neither calls the API; set it back only for a CMP sidecar or Vault plugin), and the notifications controller gets a ClusterRole only for apps-in-any-namespace or self-service, neither used here. Major bump 9.7.1 → 10.x on 2026-07-16 required opting out of the chart's new default NetworkPolicies (`global.networkPolicy.create: false`) — see Deployment Notes below.
- **App Version:** `v3.6.6`
- **Deployment:** Self-managed via ArgoCD
- **Sync Wave:** `-50` (after `tigera-operator` at -100; everything else follows)
- **Sync Options:** `ServerSideApply=true`
- **URL:** `https://argocd.k8s.n37.ca`

:::info Version history

- **2026-12-19:** Application Controller **2 replicas → 1** (homelab #1345): controller-0 ran all 38 apps, controller-1 none. Its memory request went 1Gi → 1536Mi the same day (#1344).
- **2026-12-16:** chart 10.20.12 / v3.6.6. The rollout refreshed every app at once and OOM-killed the repo-server at its 512Mi limit; the stale `.git/HEAD.lock` it left in the cache emptyDir kept 29 apps at sync `Unknown` until removed. Repo-server limit raised to **1Gi** (homelab #1320). See [Troubleshooting](#many-apps-at-sync-unknown-stale-headlock).
- **2026-07-16:** chart 9.7.1 → 10.x (opted out of the chart's default NetworkPolicies).
- **2026-04-25:** Application Controller memory 1536Mi → 2Gi after an OOM kill at 31 apps (PR #590). (This was thought to be Gatekeeper's maximum. It is not: `argocd` is excluded from `container-limits`, see below.)
- **2026-02-05:** Server-Side Apply enabled (PR #376).
:::

## Purpose

ArgoCD serves as the foundation of the GitOps workflow by:

- Monitoring git repositories for configuration changes
- Automatically syncing desired state to the cluster
- Providing visualization of application health
- Managing application lifecycle and rollbacks
- Enforcing declarative infrastructure as code

## Architecture

### GitOps Flow

```mermaid
graph LR
    Dev["👨‍💻 Developer\ngit push"]
    GitHub["GitHub\nimcbeth/homelab"]

    subgraph ArgoCD ["ArgoCD  ·  argocd.k8s.n37.ca"]
        Repo["Repo Server\n(clone + render)"]
        Ctrl["App Controller\n(diff + sync)"]
        API["API Server\n(UI + CLI)"]
    end

    subgraph K8s ["Kubernetes Cluster"]
        Resources["Kubernetes Resources\n(Deployments, Services, CRDs …)"]
    end

    Dev -->|"git push main"| GitHub
    GitHub -->|"SSH poll  every ~3 min"| Repo
    Repo -->|"Helm render\nKustomize render"| Ctrl
    Ctrl -->|"kubectl apply (SSA)"| Resources
    Resources -->|"live state"| Ctrl
    Ctrl --> API
```

### Application Structure (38 apps, sync-wave ordered)

```mermaid
graph TB
    Bootstrap["Bootstrap ArgoCD Application\n(self-managed, sync-wave -50)"]

    subgraph Wave1 ["-100 to -30  —  Infrastructure Foundation"]
        I1["tigera-operator  -100\nCalico CNI"]
        I2["istio-base/istiod/cni/ztunnel  -45 to -42\nService mesh"]
        I3["network-policies  -40\nNamespace isolation"]
        I4["metallb  -35\nLoadBalancer IPs"]
    end

    subgraph Wave2 ["-25 to -6  —  Platform Services"]
        P1["sealed-secrets  -25"]
        P2["cert-manager  -10\nexternal-dns  -9"]
        P3["kube-prometheus-stack  -15\nloki  -12  alloy  -11  tempo  0"]
        P4["gatekeeper  -6\ngatekeeper-policies  -5"]
        P5["velero  -5\nfalco  -5\ntrivy-operator  0"]
        P6["istio-gateway  -4\nLAN gateway (HTTP/S)"]
    end

    subgraph Wave3 ["-8 to 0  —  Applications"]
        A1["argo-workflows  -8\nargo-events  -8"]
        A2["localstack  -7\nzot  -2"]
        A3["lifeonabike  5\nuptime-kuma  0\noauth2-proxy  0"]
    end

    Bootstrap --> Wave1 --> Wave2 --> Wave3
```

### Self-Management

ArgoCD manages its own deployment through a bootstrap Application manifest. This creates a self-healing, self-upgrading system where ArgoCD's configuration is version-controlled in git.

### Components

**Application Controller:**

- Monitors git repositories
- Compares desired state (git) vs actual state (cluster)
- Synchronizes resources
- Replicas: 1 (2 until 2026-12-19; sharding is per destination cluster, so with only the in-cluster destination the second replica did no work and was not a standby)

**Repo Server:**

- Clones git repositories
- Renders Helm charts and Kustomize configurations
- Caches rendered manifests

**API Server:**

- Provides web UI and API
- Handles authentication and authorization
- Service Type: ClusterIP

**Dex:**

- OAuth2/OIDC authentication provider built into ArgoCD
- GitHub connector configured for SSO login
- See [GitHub OIDC](#github-oidc-via-dex) below

## Stale repo cache after chart bumps

After merging a chart bump and applying the Application manifest, ArgoCD frequently reports **`Synced + Healthy` while the pods still run the OLD image**. The app-controller rendered from a cached copy of the chart and is comparing against that render.

Observed **14+ times**, including all ten apps simultaneously in one 2026-09-06 batch — and it affects plain `base/` git-source files (cloudflared, pvc-ro-remediator), not just Helm chart sources. Treat it as the norm for bumps, not an anomaly.

:::warning Verify the running image, never just ArgoCD status

```bash
kubectl get deploy/<name> -n <ns> -o jsonpath='{.spec.template.spec.containers[0].image}'
```

If it still shows the old tag:

```bash
kubectl annotate application <app> -n argocd argocd.argoproj.io/refresh=hard --overwrite
sleep 25
kubectl patch application <app> -n argocd --type=merge \
  -p '{"operation":{"initiatedBy":{"username":"manual"},"sync":{"prune":true}}}'
```

:::

### Do not confuse this with chart-label drift

Chart-label drift (`helm.sh/chart`, `app.kubernetes.io/version` changing on a bump) is a *different* thing and **selfHeal resolves it natively in 30-60 seconds** — verified empirically on 2026-07-12 with a controlled SSA-label corruption test. Earlier docs claimed those needed a manual sync; that was misdiagnosis from force-syncing before selfHeal had a chance. Wait 60s before intervening.

A third variant exists that selfHeal can *never* fix: when the chart renders a field the apiserver strips, desired and live cannot converge. See the [Kafka page](./kafka.md#gotchas) for the strimzi `kafkas` CRD case and the `ignoreDifferences` remedy.

## Chart v10 NetworkPolicy default

Chart v10.0.0 (released 2026-07-16-ish) flipped `global.networkPolicy.create` from `false` → `true`. The chart now installs its own NetworkPolicies by default. On this cluster we manage argocd NetPols separately in `manifests/base/network-policies/argocd/network-policy.yaml`, so we opt out explicitly:

```yaml
# manifests/base/argocd/argocd-config.yaml
global:
  networkPolicy:
    create: false
```

Without the opt-out, the chart-managed policies would overlap with our hand-written ones and create conflicting rules. Applied in PR #820 as a no-op-at-9.7.1 pre-flight before the v10 chart bump in PR #815.

## Deployment Configuration

### Application Manifest

**Location:** `manifests/applications/argocd.yaml`

```yaml
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: argocd
  namespace: argocd
  annotations:
    argocd.argoproj.io/sync-wave: "-50"
spec:
  project: infrastructure
  sources:
    - chart: argo-cd
      repoURL: https://argoproj.github.io/argo-helm
      targetRevision: 9.5.4
      helm:
        releaseName: argocd
        valueFiles:
          - $argocd/manifests/base/argocd/argocd-config.yaml
    - path: manifests/base/argocd
      repoURL: git@github.com:imcbeth/homelab.git
      targetRevision: HEAD
      ref: argocd
  destination:
    server: https://kubernetes.default.svc
    namespace: argocd
  syncPolicy:
    automated:
      prune: true
      selfHeal: true
    syncOptions:
      - CreateNamespace=true
      - ServerSideApply=true
```

### Configuration Values

**Location:** `manifests/base/argocd/argocd-config.yaml`

```yaml
server:
  service:
    type: ClusterIP
configs:
  cm:
    url: https://argocd.k8s.n37.ca
    dex.config: |
      connectors:
        - type: github
          id: github
          name: GitHub
          config:
            clientID: $argocd-github-secret:client-id
            clientSecret: $argocd-github-secret:client-secret
            redirectURI: https://argocd.k8s.n37.ca/api/dex/callback
            loadAllGroups: false
  rbac:
    policy.csv: |
      g, imcbeth, role:admin
      g, mcp, role:readonly
      p, role:readonly, applications, get, *, allow
      p, role:readonly, applications, list, *, allow
    policy.default: role:''
controller:
  replicas: 1
```

## Access and Authentication

### GitHub OIDC via Dex

ArgoCD uses GitHub OAuth for login via the built-in Dex OIDC provider. Visiting `https://argocd.k8s.n37.ca` shows a "Log in via GitHub" button.

**How it works:**

1. User clicks "Log in via GitHub"
2. ArgoCD redirects to GitHub OAuth authorization page
3. GitHub redirects back to `https://argocd.k8s.n37.ca/api/dex/callback`
4. Dex exchanges the code for a token and sets the ArgoCD session

**RBAC:**

| GitHub user | ArgoCD role | Permissions |
|-------------|-------------|-------------|
| `imcbeth` | `role:admin` | Full access |
| `mcp` | `role:readonly` | Read-only on all apps |
| All others | `role:''` (denied) | No access |

`policy.default: role:''` acts as a deny-all for any GitHub user not explicitly listed.

**GitHub OAuth App:** `homelab-argocd`

- Callback URL: `https://argocd.k8s.n37.ca/api/dex/callback`
- This is a separate OAuth App from oauth2-proxy — GitHub OAuth Apps only support one callback URL per app.

**Required secret label:** The `argocd-github-secret` SealedSecret must have label `app.kubernetes.io/part-of: argocd`. Without this label, Dex silently fails to resolve `$argocd-github-secret:client-id` references and login appears broken with no clear error.

**Local admin fallback:** The local `admin` account remains active for emergency access if GitHub auth breaks.

:::warning Personal GitHub accounts require `scopes: '[preferred_username]'`
The default ArgoCD RBAC `scopes: '[groups]'` matches `g` rules against the JWT `groups` claim. Personal GitHub accounts (no org/team memberships) always have `groups: []` (empty), so `g, imcbeth, role:admin` never fires — the user logs in successfully but sees no applications.

Fix: set `scopes: '[preferred_username]'` in `configs.rbac`. ArgoCD then matches `g` rules against the `preferred_username` claim (GitHub username), and `g, imcbeth, role:admin` works correctly.

```yaml
configs:
  rbac:
    scopes: '[preferred_username]'
```

**Symptom:** Login via GitHub succeeds but ArgoCD shows an empty application list and all API calls return 403.
:::

```bash
# Get local admin password
kubectl get secret argocd-initial-admin-secret -n argocd \
  -o jsonpath="{.data.password}" | base64 -d
```

### Web UI Access

**External URL:** `https://argocd.k8s.n37.ca`

**Port Forward (for local access):**

```bash
kubectl port-forward svc/argocd-server -n argocd 8080:443
```

Then open: `https://localhost:8080`

### CLI Access

**Login (uses local admin, not GitHub):**

```bash
argocd login argocd.k8s.n37.ca --grpc-web
```

## Projects

ArgoCD organizes applications into projects for access control and resource management.

### Infrastructure Project

**Name:** `infrastructure`

**Purpose:** Core cluster infrastructure and platform services

**Applications:**

- argocd (self-management)
- istio-gateway (LAN gateway)
- metal-lb
- synology-csi
- cert-manager
- kube-prometheus-stack
- unipoller
- gatekeeper, gatekeeper-policies
- istio-base, istiod, istio-cni, istio-ztunnel
- tigera-operator
- sealed-secrets
- external-dns
- loki, alloy
- argo-workflows
- velero
- falco
- trivy-operator
- metrics-server
- network-policies

### Applications Project

**Name:** `applications` (default)

**Purpose:** User-facing applications and services

**Applications:**

- localstack
- zot
- uptime-kuma
- oauth2-proxy
- chaos-mesh
- tempo
- lifeonabike

## Sync Waves

ArgoCD uses sync waves to control deployment order. Applications are deployed in ascending order by sync wave annotation.

**Current Sync Wave Configuration:**

```
-100: tigera-operator (CNI foundation)
 -50: ArgoCD (self-management)
 -45: istio-base (mesh CRDs)
 -44: istiod (mesh control plane)
 -42: istio-cni, istio-ztunnel (mesh data plane)
 -40: network-policies (must be in place before workloads)
 -35: MetalLB (networking layer)
 -30: synology-csi (storage)
 -25: sealed-secrets (decrypt before other apps)
 -20: unipoller (metrics collection)
 -15: kube-prometheus-stack (monitoring)
 -12: loki (log aggregation)
 -11: alloy (log collection + OTLP forwarding, replaced Promtail 2026-03-01)
 -10: cert-manager, external-dns, metrics-server
  -8: argo-workflows (CI/CD automation)
  -7: localstack (S3 mock for Velero)
  -6: gatekeeper (admission control + ConstraintTemplates)
  -5: gatekeeper-policies, velero, falco
   0: (default) most applications
```

**Why This Matters:**

- Storage must be ready before applications request PVCs
- Load balancer must be ready before services request LoadBalancer IPs
- Monitoring should deploy early to track other applications

## Automated Sync Policies

All applications have automated sync enabled with these policies:

**prune: true**

- Automatically removes resources deleted from git
- Keeps cluster in sync with repository

**selfHeal: true**

- Automatically reverts manual changes to resources
- Enforces git as the single source of truth

**CreateNamespace: true**

- Automatically creates target namespace if it doesn't exist

## Common Operations

### List All Applications

```bash
# CLI
argocd app list --grpc-web

# kubectl
kubectl get applications -n argocd
```

### Get Application Status

```bash
# Detailed status
argocd app get <app-name> --grpc-web

# YAML manifest
kubectl get application <app-name> -n argocd -o yaml
```

### Manually Sync Application

```bash
# Sync specific application
argocd app sync <app-name> --grpc-web

# Sync with prune
argocd app sync <app-name> --prune --grpc-web
```

:::warning Force Sync
`argocd app sync --force` is incompatible with `ServerSideApply=true` (used by most apps in this cluster). It will fail with "error validating options: --force cannot be used with --server-side". Use normal sync or `Replace=true` instead.
:::

### Refresh Application

```bash
# Refresh (re-compare git vs cluster)
argocd app get <app-name> --refresh --grpc-web

# Hard refresh (clear cache)
argocd app get <app-name> --hard-refresh --grpc-web
```

### View Application Logs

```bash
# Sync logs
argocd app logs <app-name> --grpc-web

# Follow logs
argocd app logs <app-name> --follow --grpc-web
```

## Git Repository Configuration

### Repository Secret

**Location:** `secrets/argocd-git-access.yaml` (git-crypt encrypted)

Contains SSH private key for accessing the private homelab repository.

**Apply Secret:**

```bash
kubectl apply -f secrets/argocd-git-access.yaml
```

### Repository Connection

```bash
# List connected repositories
argocd repo list --grpc-web

# Add new repository (if needed)
argocd repo add git@github.com:imcbeth/homelab.git \
  --ssh-private-key-path ~/.ssh/id_rsa --grpc-web
```

## Alerting

Three PrometheusRule alerts fire on sustained app-state anomalies. They complement (not replace) the built-in `ArgoCDAppNotHealthy` rules from kube-prometheus-stack, which only trigger on `Degraded` transitions.

Manifest: `manifests/base/kube-prometheus-stack/argocd-alerts.yaml`

| Alert | Trigger | Wait | Rationale |
|---|---|---|---|
| `ArgoCDAppProgressing` | `argocd_app_info{health_status="Progressing"} == 1` | 1h | Long enough to skip normal rollouts; catches sustained `Progressing` from pods stuck in `RunContainerError`, unfinished Jobs, stalled Deployments |
| `ArgoCDAppDegraded` | `argocd_app_info{health_status="Degraded"} == 1` | 15m | Stronger signal — ArgoCD has decided something has definitively failed. Shorter wait because Degraded doesn't occur during normal rollouts |
| `ArgoCDAppUnknown` | `health_status="Unknown"` **OR** `sync_status="Unknown"` for 30m | 30m | The `or` matters: `argocd_app_info` has separate `health_status` and `sync_status` labels. Sealed-secrets 2026-06-21 was `health=Healthy` (runtime fine) but `sync=Unknown` (chart repo 404 → can't render manifests to compare). Either being Unknown means reconciliation is blind |

**Motivating incident** (2026-07-12): chaos-mesh app sat in `Synced + Progressing` for 11 days because 3 of its pods were `RunContainerError`. No default rule fired. `ArgoCDAppProgressing` (1h) would have caught it ~1h after the initial failure. See the [chaos-mesh troubleshooting section](./chaos-mesh.md#chaos-mesh-pods-running-pauselatest-self-lockup) for the full incident.

**Verification pattern** — the alert lifecycle for `ArgoCDAppUnknown` was observed live: `pending` for ~1 minute (4 eval samples for sealed-secrets) → `inactive` when sync transitioned to `Synced` before the 30m `for:` threshold. Confirms tuning is right:

```promql
count_over_time(ALERTS{alertname="ArgoCDAppUnknown",alertstate="pending"}[2h])   # went to 4
count_over_time(ALERTS{alertname="ArgoCDAppUnknown",alertstate="firing"}[2h])    # stayed 0
```

## Troubleshooting

### Application Won't Sync

**Check sync status:**

```bash
kubectl get application <name> -n argocd -o yaml | grep -A 20 "status:"
```

**Common issues:**

- Invalid YAML syntax in manifests
- Missing dependencies (e.g., storage class doesn't exist)
- Resource conflicts
- CRD not installed

**Force refresh and sync:**

```bash
argocd app get <name> --refresh --grpc-web
argocd app sync <name> --grpc-web
```

### Out of Sync Resources

**View diff:**

```bash
argocd app diff <name> --grpc-web
```

**Manual kubectl apply:**

```bash
kubectl apply -f manifests/applications/<app-name>.yaml
```

:::warning Application Manifest Updates
Files in `manifests/applications/` are NOT auto-deployed by ArgoCD self-management. After merging changes to Application manifests, you must run `kubectl apply -f manifests/applications/<app>.yaml` to update the Application spec in-cluster.
:::

### ServerSideApply Drift (ignoreDifferences)

When `ServerSideApply=true` is enabled, Kubernetes populates default values on resources that aren't in the Helm chart template (e.g., `imagePullPolicy`, `revisionHistoryLimit`, readiness probe defaults, `dnsPolicy`, `restartPolicy`, `schedulerName`, etc.). This causes perpetual OutOfSync in ArgoCD.

**Solution:** Add comprehensive `ignoreDifferences` with `jqPathExpressions` and enable `RespectIgnoreDifferences=true`:

```yaml
spec:
  ignoreDifferences:
    - group: apps
      kind: DaemonSet
      jqPathExpressions:
        - .metadata.labels
        - .metadata.annotations
        - .spec.revisionHistoryLimit
        - .spec.template.spec.containers[].imagePullPolicy
        # ... all K8s-defaulted fields
  syncPolicy:
    syncOptions:
      - ServerSideApply=true
      - RespectIgnoreDifferences=true
```

**Affected applications (as of 2026-02-05):**

- `istio-ztunnel` - DaemonSet K8s-defaulted fields (PR #379, #380)
- `tigera-operator` - Installation CR operator-populated defaults (PR #381)
- `kube-prometheus-stack` - Grafana secret checksum drift

### ArgoCD Pods Not Running

**Check pod status:**

```bash
kubectl get pods -n argocd
```

**View logs:**

```bash
kubectl logs -n argocd deployment/argocd-server
kubectl logs -n argocd deployment/argocd-application-controller
kubectl logs -n argocd deployment/argocd-repo-server
```

### Many Apps at Sync `Unknown`: Stale `HEAD.lock`

**Symptom:** many Applications (29 on 2026-12-16) go to sync status `Unknown` at once, usually right after an Argo CD upgrade, and refreshing does not help. The repo-server logs show `Unable to create '/tmp/_argocd-repo/<uuid>/.git/HEAD.lock': File exists`.

**Cause:** the repo-server was killed (for example OOM) in the middle of a `git checkout`. The lock lives in the repo cache, an emptyDir that survives container restarts, so every later checkout of that repository fails.

**Fix:**

```bash
# 1. Find the lock path
kubectl logs -n argocd deploy/argocd-repo-server --tail=200 | grep -o "/tmp/_argocd-repo/[^']*HEAD.lock" | sort -u

# 2. Make sure no git process is still running
kubectl exec -n argocd deploy/argocd-repo-server -- ps aux | grep -v grep | grep git

# 3. Remove the lock, then hard-refresh the apps
kubectl exec -n argocd deploy/argocd-repo-server -- rm /tmp/_argocd-repo/<uuid>/.git/HEAD.lock
```

The memory limit was raised to 1Gi so the upgrade-time refresh storm no longer triggers the OOM.

### Git Repository Connection Issues

**Test SSH key:**

```bash
ssh -T git@github.com
```

**Verify repository secret:**

```bash
kubectl get secret -n argocd | grep repo
```

### Self-Healing Not Working

**Check sync policy:**

```bash
kubectl get application <name> -n argocd -o yaml | grep -A 5 "syncPolicy:"
```

**Ensure selfHeal is enabled:**

```yaml
syncPolicy:
  automated:
    selfHeal: true
```

## Updating ArgoCD

### Helm Chart Updates

To update to a newer ArgoCD version:

1. Check [ArgoCD releases](https://github.com/argoproj/argo-cd/releases) for changes
2. Update `targetRevision` in `manifests/applications/argocd.yaml`
3. Review CHANGELOG for breaking changes
4. Commit and push changes
5. ArgoCD will self-upgrade automatically

**Example:**

```yaml
targetRevision: 9.5.0  # Update from 9.4.2
```

### Configuration Changes

To modify ArgoCD settings:

1. Edit `manifests/base/argocd/argocd-config.yaml`
2. Commit and push
3. ArgoCD syncs and applies changes automatically

## Best Practices

### Application Organization

- Use descriptive application names
- Set appropriate sync waves
- Use projects for access control
- Document sync dependencies

### Git Workflow

- Always use pull requests for main branch
- Test changes in feature branches
- Use meaningful commit messages
- Tag releases for rollback capability

### Sync Policies

- Enable automated sync for stable applications
- Use manual sync for critical changes
- Enable prune for complete state management
- Use selfHeal for production stability

### Monitoring

- Watch ArgoCD UI for sync failures
- Set up alerts for out-of-sync applications
- Monitor ArgoCD resource usage
- Review sync history regularly

## Resource Usage

**Application Controller (1 replica):**

- CPU: 100m request / 500m limit
- Memory: 1536Mi request / **2Gi limit**
- History: OOMKilled at 1Gi (25 apps), again at 1536Mi (31 apps, v3.3.8). Limit bumped to 2Gi 2026-04-25. Request 1Gi → 1536Mi on 2026-12-19 (homelab #1344; VPA target 1850Mi, 30-day peak 1624Mi).

**Repo Server:**

- CPU: 25m request / 500m limit
- Memory: 256Mi request / **1Gi limit** (512Mi until 2026-12-16)
- 30-day peak 492Mi before the 2026-12-16 OOM kill; an upgrade that refreshes every app at once pushes it past 512Mi

**API Server:**

- CPU: 25m request / 200m limit
- Memory: 128Mi request / 256Mi limit

**Redis:**

- CPU: 10m request / 100m limit
- Memory: 64Mi request / 128Mi limit

**Dex, ApplicationSet and Notifications controllers:** 64Mi / 64Mi / 32Mi requests.

**Total:** ~2.1Gi memory requests across all ArgoCD components (1.5Gi of it the single controller), as of 2026-12-19.

:::info Application Controller Memory
The 2Gi limit is **not** a Gatekeeper ceiling: the `argocd` namespace is in `container-limits`' `excludedNamespaces` (verified 2026-12-19). Earlier versions of this page and of the values file said otherwise. If the controller OOMKills at 2Gi, raise its limit in `manifests/base/argocd/argocd-config.yaml`; no policy change is needed.
:::

## Related Documentation

- [Monitoring Overview](../monitoring/overview.md)
- [kube-prometheus-stack](./kube-prometheus-stack.md)
- [Synology CSI Storage](../storage/synology-csi.md)
- [GitOps Workflow Guide](../kubernetes/cluster-configuration.md)

## References

- [ArgoCD Official Documentation](https://argo-cd.readthedocs.io/)
- [ArgoCD GitHub Repository](https://github.com/argoproj/argo-cd)
- [Helm Chart Repository](https://github.com/argoproj/argo-helm)

---

**Last Updated:** 2026-12-19
