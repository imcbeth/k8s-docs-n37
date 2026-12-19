# Falco Runtime Security

## Production Status

**Status:** ✅ **OPERATIONAL** (Deployed: 2026-01-29, PR #336)

| Component | Status | Resources |
|-----------|--------|-----------|
| Falco DaemonSet | Running on all 5 nodes | 50m/128Mi → 500m/512Mi |
| Falcosidekick | Running | 10m/32Mi → 100m/64Mi |
| Falcosidekick WebUI | Running | 10m/32Mi → 100m/128Mi |
| Redis (redis-stack) | Running | 50m/1536Mi → 200m/2Gi |

**Operational Highlights:**

- ✅ Falco monitoring syscalls on all nodes
- ✅ Modern eBPF driver (efficient on ARM64)
- ✅ Prometheus metrics being scraped (30s interval)
- ✅ Grafana dashboard displaying real-time events
- ✅ AlertManager receiving critical/warning alerts
- ✅ Loki receiving all security events
- ✅ Custom rules for homelab environment

## Overview

Falco is a cloud-native runtime security tool that detects unexpected application behavior and alerts on threats at runtime. It uses eBPF to monitor system calls and can detect:

- Container escape attempts
- Privilege escalation
- Reverse shell connections
- Cryptocurrency mining
- Sensitive file access
- Anomalous network activity

## Architecture

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                           FALCO ARCHITECTURE                                  │
└─────────────────────────────────────────────────────────────────────────────┘

  NODE 1              NODE 2              NODE 3              NODE 4              NODE 5
┌──────────┐       ┌──────────┐       ┌──────────┐       ┌──────────┐       ┌──────────┐
│  Falco   │       │  Falco   │       │  Falco   │       │  Falco   │       │  Falco   │
│ DaemonSet│       │ DaemonSet│       │ DaemonSet│       │ DaemonSet│       │ DaemonSet│
│  (eBPF)  │       │  (eBPF)  │       │  (eBPF)  │       │  (eBPF)  │       │  (eBPF)  │
└────┬─────┘       └────┬─────┘       └────┬─────┘       └────┬─────┘       └────┬─────┘
     │                  │                  │                  │                  │
     │                  │    gRPC :5060    │                  │                  │
     └──────────────────┴──────────────────┴──────────────────┴──────────────────┘
                                           │
                                    ┌──────▼──────┐
                                    │ Falcosidekick│
                                    │  (router)    │
                                    └──────┬──────┘
                                           │
              ┌────────────────────────────┼────────────────────────────┐
              │                            │                            │
       ┌──────▼──────┐              ┌──────▼──────┐              ┌──────▼──────┐
       │ Alertmanager │              │    Loki     │              │  WebUI      │
       │  :9093       │              │   :3100     │              │  :2802      │
       │ (critical)   │              │  (all logs) │              │ (visual)    │
       └─────────────┘              └─────────────┘              └─────────────┘
```

## Deployment

Falco is deployed via ArgoCD using the official Falcosecurity Helm chart.

**ArgoCD Application:** `manifests/applications/falco.yaml`

**Configuration:** `manifests/base/falco/values.yaml`

**Version:** Helm chart 9.2.2 (Falco 0.45.2, falcoctl 0.14.3, falcosidekick 2.35.1, falcosidekick-ui 2.3.1; as of 2026-12-19, verified against the cluster)

**Sync Wave:** -5 (after monitoring stack for Prometheus/Loki integration)

### Resource Configuration

Optimized for Raspberry Pi 5 cluster:

| Component | CPU Request | CPU Limit | Memory Request | Memory Limit |
|-----------|-------------|-----------|----------------|--------------|
| Falco | 50m | 500m | 128Mi | 512Mi |
| Falcosidekick | 10m | 100m | 32Mi | 64Mi |
| Falcosidekick WebUI | 10m | 100m | 32Mi | 128Mi |
| Redis (redis-stack) | 50m | 200m | 1536Mi | 2Gi |
| WebUI init container | 10m | 50m | 32Mi | 64Mi |

:::note Redis Memory Sizing (Updated 2026-07-15 — the 3-PR fix arc)
The redis-stack server (with RediSearch, TimeSeries, JSON, Bloom, Gears modules) requires significantly more memory than plain redis. `maxmemory` only caps key data, NOT module overhead (indexes, metadata) OR BGSAVE fork copy-on-write spike. Container memory limit must account for all three.

**Working configuration (as of 2026-07-15):**

- **Storage**: 2Gi PVC (expanded from 1Gi when 99% full, PR #473)
- **Memory limit**: 2Gi (Gatekeeper max), request 1536Mi
- **TTL**: 7 days (was 30d — see saga below)
- **Eviction**: `allkeys-lru` with `maxmemory: 1000mb`
- **Persistence**: disabled with `save ""` (avoids fork memory spike)

```yaml
falcosidekick:
  webui:
    ttl: "7d"                       # was 30d; see saga
    redis:
      storageSize: "2Gi"
      resources:
        requests:
          memory: 1536Mi
        limits:
          memory: 2Gi                # Gatekeeper cap
      customConfig:                  # NOT `config:` — see saga
        - "maxmemory 1000mb"
        - "maxmemory-policy allkeys-lru"
        - 'save ""'                  # disable RDB → no fork spike
```

**Chart key gotcha:** the correct key is `webui.redis.customConfig` (a LIST of strings), NOT `webui.redis.config` (a map). Helm silently drops unknown keys → any `config:` block is ignored, live Redis runs unbounded until it hits the container limit. This bug lived silently in our config for months (876 OOMKills across 21 days) before we noticed on 2026-07-13.

**Memory budget for the 2Gi container limit:**

| Line item | MiB |
|---|---|
| Redis key data (maxmemory 1000mb) | 1000 |
| RediSearch + TimeSeries + JSON module overhead | ~300 |
| BGSAVE fork COW headroom (mitigated by `save ""`) | 600 |
| Process + kernel overhead | 148 |
| **Total budget** | **2048** |

**TTL trade-off:** 30d meant ~167k events accumulating to a 1.19 GiB dataset — pushed past `maxmemory` (1000mb) and forced constant LRU eviction plus OOM risk. 7d stabilizes around ~40k events (~280 MiB), well within budget. Falco alerts also go via AlertManager email; the sidekick UI is a live-events viewer, not the primary audit trail.

**PVC gotcha — `save ""` doesn't clean OLD dump.rdb:** disabling snapshots prevents NEW writes but leaves any existing file on disk. Redis reloads `/data/dump.rdb` on every startup regardless of the `save` config. If persistence was previously enabled, do a one-time cleanup after adding `save ""`:

```bash
kubectl exec -n falco falco-falcosidekick-ui-redis-0 -- rm -f /data/dump.rdb /data/temp-*.rdb
kubectl exec -n falco falco-falcosidekick-ui-redis-0 -- redis-cli FLUSHDB
kubectl delete pod -n falco falco-falcosidekick-ui-redis-0
```

Otherwise every "fresh" pod reloads whatever the old dump.rdb held (in our case: 322 MB compressed → 1.19 GiB in memory before the first new event lands).

**Redis memory profile diagnosis pattern** (reusable for any Redis OOM investigation):

```bash
kubectl exec -n falco falco-falcosidekick-ui-redis-0 -- redis-cli INFO memory     # used vs peak vs RSS
kubectl exec -n falco falco-falcosidekick-ui-redis-0 -- redis-cli DBSIZE          # key count
kubectl exec -n falco falco-falcosidekick-ui-redis-0 -- redis-cli MODULE LIST     # redis-stack overhead source
kubectl exec -n falco falco-falcosidekick-ui-redis-0 -- redis-cli --scan | head   # key patterns
kubectl exec -n falco falco-falcosidekick-ui-redis-0 -- redis-cli TTL <sample>    # retention
kubectl exec -n falco falco-falcosidekick-ui-redis-0 -- ls -lh /data              # persisted files
```

The 3-PR fix arc (PRs #793 → #795 → #797 in the homelab repo) — each solved a real issue but only the last one identified the root cause. Ordered chronologically so future debug sessions don't stop at "set maxmemory" like the first attempt did.

:::

:::

## Security Detection

### Built-in Rules

Falco comes with extensive default rules covering:

- **Container Threats**: Privileged containers, namespace escapes
- **File Access**: Sensitive files (/etc/shadow, /etc/passwd)
- **Process Activity**: Unexpected shell spawns, package managers
- **Network**: Outbound connections, suspicious DNS queries
- **System**: Kernel module loading, ptrace usage

### Custom Homelab Rules

Custom rules tuned for the homelab environment:

```yaml
# Cryptocurrency mining detection
- rule: Detect Cryptocurrency Mining
  desc: Detect cryptocurrency mining processes
  condition: spawned_process and proc.name in (xmrig, minerd, minergate)
  priority: CRITICAL
  tags: [cryptomining, mitre_execution]

# Reverse shell detection
- rule: Reverse Shell Detected
  desc: Detect reverse shell connections
  condition: spawned_process and proc.cmdline contains "/dev/tcp"
  priority: CRITICAL
  tags: [shell, mitre_execution]
```

### Disabled Rules (Noise Reduction)

Exactly **one** rule is disabled:

- `Terminal shell in container` — common for debugging

```bash
# Confirm, against the running engine rather than the values file:
POD=$(kubectl get pod -n falco -l app.kubernetes.io/name=falco \
  -o jsonpath='{.items[0].metadata.name}')
kubectl exec -n falco "$POD" -c falco -- \
  falco -r /etc/falco/falco_rules.yaml -r /etc/falco/rules.d/homelab-rules.yaml \
        -l 'Terminal shell in container' | jq '.rules[0].info.enabled'
```

:::note `Attach/Exec Pod` was listed here and never existed
This page previously claimed `Attach/Exec Pod` was also disabled. It is not —
and it **cannot** be, because no such rule is in the loaded ruleset. Querying it
with `falco -l 'Attach/Exec Pod'` returns nothing. It is a `k8saudit` plugin
rule, and this install loads only the `container` plugin (`load_plugins: [container]`).

Corrected 2026-11-02. Worth the note because "we disabled that noisy rule" is a
claim that quietly becomes a belief about coverage.
:::

### One rule was 99.8% of all detections

`Contact K8S API Server From Container` logged **178,428 of 178,701 matches over
seven days** (measured 2026-10-29). What it buried:

| Matches (7d) | Share | Rule |
|---:|---:|---|
| 178,428 | 99.8% | Contact K8S API Server From Container |
| 230 | 0.1% | Read sensitive file untrusted |
| 28 | 0.0% | Drop and execute new binary in container |
| 15 | 0.0% | Clear Log Activities |

This was not cosmetic. `falcosidekick-ui` keeps 7 days in Redis under
`maxmemory-policy allkeys-lru`, so roughly 25k events/day of this one rule were
actively **evicting** the 0.2% worth reading. The signal was being deleted by
the noise.

Every source was identified from the event stream in Loki — a 24h window,
24,551 events, 20 distinct sources — and all 20 were cluster components doing
the job they were deployed to do: the synology-csi PVC prober and remediator,
the Grafana and Loki config sidecars, the Flink and Strimzi operators, Calico,
Prometheus service discovery, Velero, the ArgoCD application controller, and our
own kubectl CronJobs.

Fixed in PR #1088 at the **upstream extension point**, not by disabling the rule.
`user_known_contact_k8s_api_server_activities` ships as `(never_true)` precisely
so operators can fill it in:

```yaml
- macro: user_known_contact_k8s_api_server_activities
  override:
    condition: replace
  condition: >
    (
      (k8s.ns.name in (synology-csi, uptime-kuma, default, trivy-system) and
       container.image.repository = "docker.io/alpine/k8s") or
      (k8s.ns.name = "argo-workflows" and
       container.image.repository in ("docker.io/alpine/k8s",
                                      "quay.io/argoproj/argoexec")) or
      (k8s.ns.name = "default" and
       container.image.repository in ("quay.io/kiwigrid/k8s-sidecar",
                                      "docker.io/kiwigrid/k8s-sidecar")) or
      ...
    )
```

The rule **stays enabled**, so an unexpected container talking to the API server
still fires. Exemptions are **(namespace AND image) pairs, never image alone** —
a compromised pod running `alpine/k8s` anywhere other than the namespaces
that legitimately do still alerts, and that pairing is most of the value of
keeping the rule on at all.

:::warning Falco matches the runtime's image name, not the pod spec's
`container.image.repository` is the name containerd recorded for the image. containerd keeps one name per digest: on 2026-12-19 Grafana's k8s-sidecar (spec `quay.io/kiwigrid/k8s-sidecar:2.18.0`) and Loki's (`docker.io/kiwigrid/k8s-sidecar:2.18.0`) shared a digest, the docker.io pull came first, and Grafana's events arrived as `docker.io/…`, slipping past a quay.io-only exemption (10 events in 6h). When two registries serve the same image, list both names (homelab #1340). The same day the `trivy-system` compliance-reporter moved to `alpine/k8s` and was added.
:::

Result after rollout: **zero matches in 8 minutes**, down from ~25k/day.

:::tip Verify an override by compiling it, not by reading it
`falco --validate` only proves the file parses. To prove an override actually
landed in the rule, compile it and inspect `condition_compiled`:

```bash
falco -r /etc/falco/falco_rules.yaml -r /etc/falco/rules.d/homelab-rules.yaml \
      -l 'Contact K8S API Server From Container' \
  | jq -r '.rules[0] | "enabled=\(.info.enabled)", .details.condition_compiled'
```

Expect the trailing `and not ((k8s.ns.name in (synology-csi, …)) or …)` clause
and `enabled=true`. This check also confirmed the override survived the
9.2.1 → 9.2.2 chart bump on 2026-11-01.
:::

:::caution Two upstream allowlist entries do not match our images
`velero/velero` and `prom/prometheus` are already in upstream's
`k8s_containers` allowlist, but spelled **unqualified**. Our images carry the
registry prefix (`docker.io/velero/velero`, `quay.io/prometheus/prometheus`), so
they never matched and had to be listed explicitly. Expect the same wherever
upstream rules allowlist images by bare name.
:::

## Upgrading Falco

Chart 9.2.0 (2026-09-22) moved the engine **0.44.1 → 0.45.0** and falcoctl 0.13.0 → 0.14.2.
The chart version alone understates this — always compare `appVersion`:

```bash
helm search repo falcosecurity/falco --versions | head -5
```

A DaemonSet on every node makes falco the app where a bad upgrade is most visible, so it is
applied **last** in any batch and watched through the roll. Expect ~4 minutes at 4/5 ready
while pods cycle one at a time.

### Three things that look like problems on this chart and are not

**1. `priorityClassName` disappeared from the chart's values in 9.2.0.**
We set it to `""`, which renders **zero occurrences in both 9.1.0 and 9.2.0**, and the live
DaemonSet has none. It is a dead value we carry; its removal changes nothing. Verify this
class of finding by rendering both versions and diffing, not by reading the values schema:

```bash
helm template falco falcosecurity/falco --version 9.2.0 \
  -f manifests/base/falco/values.yaml --namespace falco | grep -c priorityClassName
```

**2. The wait-container image became a bare `curlimages/curl`** (was `appropriate/curl`).
A bare name has no registry prefix, and `K8sAllowedRepos` matches prefixes like `docker.io`
with `enforcementAction: deny` — and the `falco` namespace is **not** in its
`excludedNamespaces`. It never reaches admission: that Pod is annotated
`helm.sh/hook: test-success`, a Helm **test** hook ArgoCD does not apply. Confirmed absent
from the cluster under both chart versions.

**3. Custom-rule log lines carrying file positions look like rejections.**

```
In rules content: (/etc/falco/rules.d/homelab-rules.yaml:0:0)
    rule 'Detect Cryptocurrency Mining': (/etc/falco/rules.d/homelab-rules.yaml:11:2)
```

These are `LOAD_DEPRECATED_ITEM` **warnings**, not load failures. Distinguish them by
grepping for hard errors, which should return zero:

```bash
kubectl -n falco logs ds/falco -c falco --tail=500 \
  | grep -icE "LOAD_ERR|cannot load|failed to load rules|invalid rule"
```

### Verify falco is WORKING, not merely Running

A falco pod that started but loaded no rules looks identical in `kubectl get pods`. Confirm
the engine is evaluating:

```bash
# hard rule errors — must be 0
kubectl -n falco logs ds/falco -c falco --tail=500 | grep -icE "LOAD_ERR|invalid rule"

# detections in the last 10 minutes — should be non-zero on an active cluster
kubectl -n falco logs ds/falco -c falco --since=10m | grep -cE "Notice|Warning|Critical"

# the probe actually opened
kubectl -n falco logs ds/falco -c falco --tail=200 | grep -i "Opening 'syscall' source"
```

After the 0.45.0 upgrade: 0 hard errors, 18 detections in 10 minutes, modern BPF probe open,
5/5 ready.

:::warning Deprecations that become errors in Falco 1.0.0
0.45.0 warns on two items used by this cluster's rules:

- `%container.info` — *"deprecated and no more useful, will be dropped by Falco 1.0.0"*
- `evt.dir` — *"due to the drop of enter events, `evt.dir = <` always evaluates to true"*

Neither appears in `homelab-rules.yaml` directly. They are inherited from Falco's own bundled
rules and the `spawned_process` macro our custom rules reference, so upstream will likely
resolve them — but a 1.0.0 upgrade should not be applied without re-checking.
:::

## Monitoring and Alerts

### Grafana Dashboard

Access at: `https://grafana.k8s.n37.ca`

**Dashboard: "Falco Runtime Security"**

Panels include:

- **Overview**: Critical/Error/Warning event counts (24h)
- **Event Timeline**: Security events by priority over time
- **Event Analysis**: Events by rule, namespace, and top pods
- **System Performance**: Syscall event rate and memory usage
- **Drop Rate**: Event processing efficiency

### Prometheus Alerts

PrometheusRule: `falco-security-alerts`

**Critical Alerts:**

| Alert | Description | Action Required |
|-------|-------------|-----------------|
| `FalcoCriticalSecurityEvent` | Any critical security event detected | Immediate investigation |
| `FalcoReverseShellDetected` | Reverse shell attempt | Isolate affected pod |
| `FalcoCryptominingDetected` | Cryptocurrency mining detected | Terminate and investigate |

**Warning Alerts:**

| Alert | Description | Action Required |
|-------|-------------|-----------------|
| `FalcoErrorSecurityEvent` | Error-level security events | Review within 24h |
| `FalcoHighEventRate` | >10 events/sec sustained | Investigate source |
| `FalcoDown` | Falco instance not running | Restore monitoring |
| `FalcoHighDropRate` | >1% event drop rate | Check resources |

**Info Alerts:**

| Alert | Description | Action Required |
|-------|-------------|-----------------|
| `FalcoNoEvents` | No events for 15 minutes | Verify Falco health |

### Integration Points

| System | Purpose | Port |
|--------|---------|------|
| Alertmanager | Critical/warning alerts | 9093 |
| Loki | All security events | 3100 |
| Prometheus | Metrics scraping | 8765 |
| WebUI | Visual event browser | 2802 |

## Access WebUI

The Falcosidekick WebUI provides a visual interface for browsing security events.

```bash
# Port forward to access locally
kubectl port-forward -n falco svc/falco-falcosidekick-ui 2802:2802

# Open in browser
open http://localhost:2802
```

## Common Operations

### View Recent Events

```bash
# Check Falcosidekick logs for recent events
kubectl logs -n falco deployment/falco-falcosidekick --tail=50

# Query Loki for Falco events
# In Grafana Explore, use LogQL:
{namespace="falco"} |= "priority"
```

### Test Falco Detection

```bash
# Trigger a test rule (read sensitive file)
kubectl exec -it -n default <any-pod> -- cat /etc/shadow

# Check for the event
kubectl logs -n falco daemonset/falco --tail=20 | grep shadow
```

### Check Falco Health

```bash
# Verify all Falco pods are running
kubectl get pods -n falco -o wide

# Check Falco driver status
kubectl logs -n falco daemonset/falco | grep -i driver

# View syscall processing rate
kubectl exec -n falco daemonset/falco -- cat /proc/falco/stats
```

### Update Falco Rules

```bash
# Falco rules are automatically updated via falcoctl
# To force an update:
kubectl rollout restart daemonset/falco -n falco
```

## Troubleshooting

### Falco Pods Failing to Start

**Symptom:** Falco pods in CrashLoopBackOff

**Common Causes:**

1. **Kernel headers missing**: eBPF driver needs kernel headers

   ```bash
   # Check driver logs
   kubectl logs -n falco daemonset/falco -c falco-driver-loader
   ```

2. **Insufficient privileges**: Falco needs privileged mode

   ```bash
   # Verify securityContext
   kubectl get daemonset -n falco falco -o yaml | grep -A5 securityContext
   ```

### High Event Drop Rate

**Symptom:** `FalcoHighDropRate` alert firing

**Solution:**

1. Increase buffer size in values.yaml:

   ```yaml
   driver:
     modernEbpf:
       bufSizePreset: 8  # Increase from 4
   ```

2. Or reduce event volume with rule tuning

### No Events Being Generated

**Symptom:** Falco running but no events in logs

**Check:**

1. Verify driver is loaded:

   ```bash
   kubectl exec -n falco daemonset/falco -- cat /proc/falco/loaded
   ```

2. Check if rules are loaded:

   ```bash
   kubectl exec -n falco daemonset/falco -- falcoctl artifact list
   ```

### WebUI Shows No Events After Redis Restart

**Symptom:** Falcosidekick WebUI is running but shows 0 events; events continue to appear in Falcosidekick logs.

**Cause:** The RediSearch index is created only when the WebUI pod starts. If Redis is restarted independently (e.g., by ArgoCD sync or OOM), the WebUI continues running but its index is gone — new events are written but the search queries return nothing.

**Fix:** Restart the WebUI pod to force index recreation:

```bash
kubectl rollout restart deployment/falco-falcosidekick-ui -n falco
```

### Alertmanager Not Receiving Alerts

**Check Falcosidekick configuration:**

```bash
kubectl logs -n falco deployment/falco-falcosidekick | grep -i alertmanager
```

**Verify network connectivity:**

```bash
kubectl exec -n falco deployment/falco-falcosidekick -- \
  wget -qO- --timeout=5 http://alertmanager-operated.monitoring:9093/-/healthy
```

## Network Policy

Falco namespace has a NetworkPolicy restricting traffic:

**Allowed Ingress:**

- Prometheus (metrics scraping on 8765, 2801)
- Internal namespace communication (gRPC 5060, HTTP 2801, WebUI 2802)

**Allowed Egress:**

- DNS (kube-system:53)
- Kubernetes API (6443)
- Alertmanager (monitoring:9093)
- Loki (loki:3100)
- HTTPS for rule downloads (443)

## Configuration Files

| File | Purpose |
|------|---------|
| `manifests/applications/falco.yaml` | ArgoCD Application definition |
| `manifests/base/falco/values.yaml` | Helm values (driver, resources, rules) |
| `manifests/base/falco/falco-alerts.yaml` | PrometheusRule for security alerts |
| `manifests/base/grafana/dashboards/falco-security-dashboard.yaml` | Grafana dashboard |
| `manifests/base/network-policies/falco/network-policy.yaml` | Network isolation |

## Security Considerations

- **Privileged Mode**: Falco requires privileged containers to access syscalls
- **Host PID Namespace**: Required for process monitoring
- **eBPF**: Uses kernel-level tracing (requires compatible kernel)
- **gRPC**: Events sent to Falcosidekick over unencrypted gRPC (internal only)
- **Rule Updates**: Automatic updates may introduce new detection rules

## Resources

- **Official Documentation**: [falco.org/docs](https://falco.org/docs/)
- **Helm Chart**: [github.com/falcosecurity/charts](https://github.com/falcosecurity/charts)
- **Rules Reference**: [falco.org/docs/rules](https://falco.org/docs/rules/)
- **Falcosidekick**: [github.com/falcosecurity/falcosidekick](https://github.com/falcosecurity/falcosidekick)

## Related Documentation

- [Trivy Operator](./trivy-operator.md) - Container vulnerability scanning
- [Network Policies](../security/network-policies.md) - Falco namespace isolation
- [Grafana Dashboards](../monitoring/grafana-dashboards.md) - Security dashboards

---

**Last Updated:** 2026-12-19
