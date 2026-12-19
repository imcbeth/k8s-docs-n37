# Istio Ambient Service Mesh

## Overview

Istio Ambient mode provides a sidecarless service mesh architecture for the homelab cluster. It handles mTLS encryption, L4 authorization, and telemetry without injecting sidecar proxies into application pods.

**Version:** 1.31.6 (Helm charts: base, istiod, cni, ztunnel; images `docker.io/istio`)
**Last Updated:** 2026-12-19

:::info 1.30.8 → 1.31.4 (2026-11-28)
The charts used to come from `istio-release.storage.googleapis.com/charts`, which stopped at 1.31.0-rc.0, so Renovate never proposed 1.31 and 1.30's end of life (2026-12-16) would have passed silently. Done in two PRs (homelab `runbooks/k8s-1.37-upgrade.md`, Phase 2; TODO O25):

1. **Repo switch at the same version (#1273):** `repoURL: https://blob.istio.io/istio-release/charts` (it answers with a 308 to `istio-release.r2.istio.io`, which Helm and Argo CD follow). The 1.30.8 tarballs had identical sha256 from both repos, and no pod restarted. Renovate now groups the four charts as `istio`, capped `<1.32`, so it cannot skip a minor.
2. **Upgrade (#1274):** rendered with our values, the istiod Deployment, mesh ConfigMap, Service and webhooks were identical apart from version and image hub (`registry.istio.io/release` → `docker.io/istio`; Istio is switching registry.istio.io off). `PILOT_AUTO_SEND_UNHEALTHY_ENDPOINTS: "false"` keeps 1.30's behaviour: 1.31 sends unhealthy endpoints by default, which with single-replica backends puts Envoy into panic routing instead of a 503.

Applying `istiod.yaml` rolls istiod *and* ztunnel (both Applications are in that file). The only effects were ~1 min of Prometheus scrape resets while each node's ztunnel restarted, and ztunnel retrying the CNI socket while istio-cni restarted. After: 7 proxies on 1.31.4, 108/108 targets.
:::

:::info Version history
Upgraded from 1.28.3 → 1.30.0 on 2026-06-01 via Renovate batch PR. The upgrade follows the standard sequential minor-version path: 1.28 → 1.29 → 1.30. No ambient-mode breaking changes in this range.

Subsequent patch bumps:

- **1.30.1** (2026-06-21, PR #741) — first bump appeared to need manual sync for CRD label drift; retrospectively (2026-07-12 empirical test) selfHeal handles this natively within 30-60s — don't panic-patch.
- **1.30.2** (2026-07-16, PR #782)
- **1.30.3** (2026-07-22, PR #826)
- **1.30.4** (2026-09-06, PR #870)
- 1.30.5–1.30.8 via Renovate; **1.31.4** on 2026-11-28 (see above)
- **1.31.5** (2026-12-07, PR #1292) and **1.31.6** (2026-12-19, PR #1331) — current. Each applied in wave order (base, then istiod + ztunnel, then cni); 7 proxies on the new version and the LAN gateway `Programmed` afterwards

All patches applied cleanly through auto-sync. Ambient-mode has been stable through the 1.30.x line.
:::

## Architecture

### Components

| Component | Type | Purpose | Resource Usage |
|-----------|------|---------|----------------|
| istiod | Deployment | Control plane, certificate management | ~6m CPU, ~35Mi |
| istio-cni-node | DaemonSet | CNI plugin for traffic redirection | ~1m CPU, ~12-15Mi per node |
| ztunnel | DaemonSet | L4 proxy, mTLS termination | ~1-2m CPU, ~1-2Mi per node |

### Why Ambient Mode?

Compared to traditional sidecar mode:

- **90% less overhead**: No per-pod sidecar proxies
- **Scales with nodes, not pods**: DaemonSets instead of sidecars
- **Simpler operations**: No sidecar injection/restart cycles

### Comparison with Linkerd (Historical)

| Metric | Linkerd | Istio Ambient | Winner |
|--------|---------|---------------|--------|
| Control plane memory | 66-73Mi | ~110Mi | Linkerd |
| Per-pod overhead | ~10-15Mi (sidecar) | 0 | Istio Ambient |
| Scales with | Pods | Nodes | Istio Ambient |
| Crossover point | - | ~5-6 pods | - |

**Decision:** Istio Ambient chosen for better scalability with many pods. Linkerd manifests were evaluated in January 2026 but never deployed. All Linkerd dead code (ArgoCD applications, values, network policies) was removed in February 2026 (PR #441).

## Installation

### ArgoCD Applications

Istio is managed via ArgoCD with the following sync wave order:

| Application | Sync Wave | Chart |
|-------------|-----------|-------|
| istio-base | -45 | CRDs and base resources |
| istiod | -44 | Control plane |
| istio-cni | -43 | CNI plugin |
| istio-ztunnel | -42 | Data plane proxy |

### Files

```
manifests/
├── applications/
│   ├── istio-base.yaml
│   ├── istiod.yaml
│   └── istio-cni.yaml      # includes ztunnel
└── base/
    ├── istio/
    │   ├── istiod-values.yaml
    │   ├── ztunnel-values.yaml
    │   └── cni-values.yaml
    └── network-policies/
        └── istio-system/
            └── network-policy.yaml
```

## Adding Namespaces to the Mesh

To add a namespace to the ambient mesh:

```bash
kubectl label namespace <namespace> istio.io/dataplane-mode=ambient
```

### Currently Meshed Namespaces

- `default` - Prometheus, Grafana, AlertManager
- `loki` - Loki, Alloy, loki-canary
- `localstack` - LocalStack S3 emulator
- `argo-workflows` - Argo Workflows server and controller
- `unipoller` - UniFi metrics exporter
- `trivy-system` - Trivy vulnerability scanner

### NetworkPolicy Requirements

**IMPORTANT**: Istio ambient uses transparent proxy - source IPs are preserved. NetworkPolicies must allow HBONE port 15008 from all communicating namespaces, not just istio-system.

#### Egress Rules (required for meshed pods to communicate out)

```yaml
egress:
  # Allow ztunnel communication
  - to:
      - namespaceSelector:
          matchLabels:
            kubernetes.io/metadata.name: istio-system
    ports:
      - protocol: TCP
        port: 15008  # HBONE
      - protocol: TCP
        port: 15012  # istiod gRPC
      - protocol: TCP
        port: 15017  # istiod webhook
```

#### Ingress Rules (required for meshed pods to receive traffic)

```yaml
ingress:
  # Allow HBONE from istio-system (ztunnel terminates tunnel)
  - from:
      - namespaceSelector:
          matchLabels:
            kubernetes.io/metadata.name: istio-system
    ports:
      - protocol: TCP
        port: 15008  # HBONE mTLS
      - protocol: TCP
        port: <app-port>  # Application port (ztunnel originates connection)

  # Allow HBONE from source namespace (transparent proxy preserves source IP)
  - from:
      - namespaceSelector:
          matchLabels:
            kubernetes.io/metadata.name: <source-namespace>
    ports:
      - protocol: TCP
        port: 15008  # HBONE mTLS (transparent proxy)
      - protocol: TCP
        port: <app-port>  # Application port
```

#### Intra-namespace Communication

For pods within the same meshed namespace to communicate:

```yaml
ingress:
  - from:
      - namespaceSelector:
          matchLabels:
            kubernetes.io/metadata.name: <same-namespace>
    ports:
      - protocol: TCP
        port: 15008  # HBONE mTLS (transparent proxy)
      - protocol: TCP
        port: <app-port>
```

## Verification

### Check mesh status

```bash
# Verify ztunnel sees workloads
istioctl ztunnel-config workloads

# Check for HBONE protocol (indicates mTLS active)
istioctl ztunnel-config workloads | grep localstack
# Should show: HBONE (not TCP)
```

### Check ArgoCD status

```bash
kubectl get applications -n argocd | grep istio
```

### Resource usage

```bash
kubectl top pods -n istio-system
```

**Current measurements (11 meshed namespaces, 38 pods in mesh), re-measured 2026-10-28:**

| Component | Instances | CPU | Memory |
|-----------|-----------|-----|--------|
| istiod | 1 | ~2m | ~64Mi |
| istio-cni-node | 5 | ~5m | ~239Mi |
| ztunnel | 5 | ~70m | ~137Mi |
| **Total** | - | **~77m** | **~440Mi** |

The earlier figures on this page (~38m / ~145Mi) were taken at 6 namespaces and 29 pods.
Memory roughly tripled as the mesh grew — worth knowing before sizing anything from the
old numbers.

Note: ztunnel CPU varies with traffic volume.

## Troubleshooting

### Pod not joining mesh

1. Verify namespace label:

   ```bash
   kubectl get namespace <ns> -o jsonpath='{.metadata.labels}'
   ```

2. Check ztunnel logs:

   ```bash
   kubectl logs -n istio-system -l app=ztunnel --tail=50
   ```

3. Verify NetworkPolicy allows egress to istio-system

### HBONE connection timeout

If ztunnel logs show errors like:

```
error="connection timed out, maybe a NetworkPolicy is blocking HBONE port 15008"
```

This indicates NetworkPolicy is blocking HBONE traffic. Check:

1. **Ingress on destination**: Must allow port 15008 from source namespace
2. **Egress on source**: Must allow port 15008 to destination namespace
3. **Transparent proxy**: Source IP is preserved, so allow from the actual source namespace (not just istio-system)

Example fix:

```yaml
# On destination namespace NetworkPolicy
ingress:
  - from:
      - namespaceSelector:
          matchLabels:
            kubernetes.io/metadata.name: <source-namespace>
    ports:
      - protocol: TCP
        port: 15008  # HBONE
      - protocol: TCP
        port: <app-port>
```

### ztunnel without XDS blackholes its whole node

After a **full cluster power cycle**, ztunnel on a node can start before `istiod` is
reachable and never recover on its own:

```
warn  xds::client  XDS client connection error: gRPC connection error connecting to
      https://istiod.istio-system.svc:15012: ... tcp connect error, retrying in 15s
```

With no XDS config it holds no workload or endpoint data, so it **resets** every inbound
connection to every ambient-enrolled pod on that node.

:::danger Nothing reports a problem
The affected pods are `Running 1/1`. Their ArgoCD applications are `Synced + Healthy`.
ztunnel itself is `1/1 Running`. `kubectl get pods` is clean. No alert fires.

On 2026-10-24 the only visible symptom was **2 of 98 Prometheus targets down** for about 12
minutes. This is why the target count is worth checking explicitly on every startup, not just
application health.
:::

The error shape misleads as well. Clients see `Connection reset by peer`, **not** a timeout —
which reads as the destination refusing the connection rather than a mesh fault, and sends you
looking at the CNI.

**Routing will look perfectly healthy.** Confirm that quickly, then stop looking at L3:

```bash
# BGP peers established, and the client node has a route to the destination block
kubectl exec -n calico-system <calico-node-pod> -c calico-node -- calico-node -bird-ready
ssh <client-node> "ip route show | grep 192.168."

# The actual tell:
kubectl logs -n istio-system <ztunnel-on-the-DESTINATION-node> --tail=40 | grep -i xds
```

**The fix is two steps, and the first alone does nothing:**

```bash
# 1. ztunnel, so it establishes XDS.
#    Wait for "Stream established" and "marking server ready".
kubectl delete pod -n istio-system <ztunnel-on-that-node>

# 2. The DESTINATION pods, so istio-cni re-enrolls them against a working ztunnel.
#    Skipping this leaves connections resetting even though ztunnel is now healthy.
kubectl delete pod -n <namespace> <pod>
```

Only pods in ambient-labelled namespaces and **not** on `hostNetwork` are affected, which
keeps the blast radius on a control-plane node small. Enumerate it with:

```bash
kubectl get ns -o json | python3 -c "
import json,sys
print([n['metadata']['name'] for n in json.load(sys.stdin)['items']
       if (n['metadata'].get('labels') or {}).get('istio.io/dataplane-mode')=='ambient'])"
```

:::tip Rolling reboots do not trigger this
Confirmed 2026-10-26: five sequential drain / reboot / uncordon cycles produced **zero** target
loss, because `istiod` stays reachable throughout. The failure needs a simultaneous cold boot
of the whole cluster. Prefer rolling over cold whenever the choice exists.
:::

### ArgoCD shows OutOfSync

:::info Resolved (2026-02-05)
All Istio ArgoCD applications are now fully Synced and Healthy after comprehensive `ignoreDifferences` were added in PRs #379, #380, and #381.
:::

OutOfSync can occur due to:

1. **Webhook caBundle drift**: Kubernetes auto-populates `caBundle` fields in webhook configurations
2. **Helm operator labels**: The Helm chart adds `app.kubernetes.io/managed-by: Helm` and `meta.helm.sh/release-*` labels at runtime
3. **ServerSideApply K8s defaults**: With `ServerSideApply=true`, Kubernetes populates default values (imagePullPolicy, revisionHistoryLimit, readinessProbe defaults, dnsPolicy, restartPolicy, schedulerName, etc.) not present in Helm templates

**Solution - Use ignoreDifferences with jqPathExpressions:**

Configure `ignoreDifferences` in ArgoCD Application specs. For DaemonSets with ServerSideApply, you must enumerate ALL Kubernetes-defaulted fields:

```yaml
spec:
  ignoreDifferences:
    # Webhook caBundle
    - group: admissionregistration.k8s.io
      kind: ValidatingWebhookConfiguration
      jqPathExpressions:
        - .webhooks[]?.clientConfig.caBundle
    # Helm operator labels
    - group: "*"
      kind: "*"
      jqPathExpressions:
        - .metadata.labels["app.kubernetes.io/managed-by"]
        - .metadata.labels["meta.helm.sh/release-name"]
        - .metadata.labels["meta.helm.sh/release-namespace"]
    # K8s-defaulted fields (required for ServerSideApply)
    - group: apps
      kind: DaemonSet
      jqPathExpressions:
        - .metadata.labels
        - .metadata.annotations
        - .spec.revisionHistoryLimit
        - .spec.template.spec.containers[].imagePullPolicy
        - .spec.template.spec.containers[].terminationMessagePath
        - .spec.template.spec.containers[].terminationMessagePolicy
        - .spec.template.spec.dnsPolicy
        - .spec.template.spec.restartPolicy
        - .spec.template.spec.schedulerName
        - .spec.template.spec.securityContext
        # ... plus env fieldRef, readinessProbe defaults, volume defaults
  syncPolicy:
    syncOptions:
      - ServerSideApply=true
      - RespectIgnoreDifferences=true
```

:::warning Application Manifest Updates
After merging `ignoreDifferences` changes, you must `kubectl apply -f manifests/applications/<app>.yaml` to update the Application spec in-cluster. ArgoCD self-management does NOT auto-deploy Application manifest changes.
:::

**To force full sync (causes brief disruption):**

```bash
# Delete and let ArgoCD recreate
kubectl delete application istio-base istiod istio-cni istio-ztunnel -n argocd
kubectl apply -f manifests/applications/istio-base.yaml
kubectl apply -f manifests/applications/istiod.yaml
kubectl apply -f manifests/applications/istio-cni.yaml
```

## NetworkPolicy

The `istio-system` namespace has a dedicated NetworkPolicy (added 2026-02-14, PR #442) controlling traffic to and from the mesh control plane:

**Allowed Ingress:**

- HBONE tunnel (port 15008) from all namespaces (bare rule, no selectors)
- istiod xDS/gRPC (ports 15010, 15012, 15014, 15017) from all namespaces
- Prometheus metrics scraping from default namespace
- Webhook calls from control plane nodes (10.0.10.0/24)
- Link-local health probes (169.254.7.127/32)

**Allowed Egress:**

- DNS, Kubernetes API
- HBONE tunnel (port 15008) to all namespaces
- External HTTPS for certificate validation

## Removal

To remove a namespace from the mesh:

```bash
kubectl label namespace <namespace> istio.io/dataplane-mode-
kubectl rollout restart deployment -n <namespace>
```

To completely remove Istio:

```bash
kubectl delete application istio-ztunnel istio-cni istiod istio-base -n argocd
kubectl delete namespace istio-system
```

## References

- [Istio Ambient Mode Documentation](https://istio.io/latest/docs/ambient/)
- [Istio Helm Charts](https://blob.istio.io/istio-release/charts)
- [Ambient Mode Getting Started](https://istio.io/latest/docs/ambient/getting-started/)
