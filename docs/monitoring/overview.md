---
title: "Monitoring Overview"
description: "Overview of monitoring and observability stack"
---

# Monitoring and Observability

Comprehensive monitoring setup providing complete visibility into infrastructure, applications, and network performance.

## Architecture Overview

The monitoring stack is built around the **kube-prometheus-stack**, which provides a complete observability solution for the Kubernetes cluster.

```
┌─────────────────────────────────────────────────────────┐
│              Metrics Collection Layer                    │
├─────────────────────────────────────────────────────────┤
│  • Node Exporter (all 5 Pi nodes)                       │
│  • kube-state-metrics (K8s objects)                     │
│  • UniFi Poller (network metrics)                       │
│  • SNMP Exporter (Synology NAS)                         │
│  • Kubelet (container metrics)                          │
│  • Control Plane: API Server, etcd, Controller Manager, │
│    Scheduler, kube-proxy                                │
│  • CoreDNS                                               │
└─────────────────────────────────────────────────────────┘
                         ↓
┌─────────────────────────────────────────────────────────┐
│              Prometheus (Time-Series DB)                 │
├─────────────────────────────────────────────────────────┤
│  • 50Gi persistent storage (Synology iSCSI)             │
│  • 20-30s scrape intervals                              │
│  • Long-term retention                                  │
│  • Recording rules for efficiency                       │
└─────────────────────────────────────────────────────────┘
                         ↓
┌─────────────────────────────────────────────────────────┐
│          Visualization & Alerting Layer                 │
├─────────────────────────────────────────────────────────┤
│  • Grafana (dashboards and visualization)               │
│  • AlertManager (alert routing)                         │
└─────────────────────────────────────────────────────────┘
```

## Current Monitoring Stack

### Core Components

#### Prometheus

**Purpose:** Central metrics collection and storage

- **Version:** v3.17.0 (30-day retention)
- **Storage:** 50Gi PVC on Synology NAS
- **Deployment:** ArgoCD-managed (sync-wave: -15)
- **Namespace:** `default`

**Capabilities:**

- Time-series metric storage
- Powerful query language (PromQL)
- Service discovery
- Alert rule evaluation

**Documentation:** [kube-prometheus-stack Guide](../applications/kube-prometheus-stack.md)

#### Grafana

**Purpose:** Metrics visualization and dashboarding

- **Pre-loaded Dashboards:** 53 dashboard ConfigMaps provisioned from git (2026-12-19), custom, community and the chart's own
- **Custom Dashboards:** Support for user-created visualizations
- **Datasources:** Pre-configured Prometheus connection
- **Authentication:** Secure admin access

**Access:**

```bash
kubectl port-forward -n default svc/kube-prometheus-stack-grafana 3000:80
```

#### AlertManager

**Purpose:** Alert aggregation and routing

- **Version:** v0.35.1 (pinned)
- **Integration:** Prometheus alert rules
- **Routing:** critical and warning alerts go to email (Gmail SMTP) and to the ntfy phone app; info is dropped on purpose. See [kube-prometheus-stack](../applications/kube-prometheus-stack.md#ntfy-push-notifications)
- **Deduplication:** Intelligent alert grouping
- **Silencing:** Temporary alert suppression

### Metric Exporters

#### Node Exporter

**Deployment:** DaemonSet on all 5 Raspberry Pi nodes

**Metrics Collected:**

- CPU usage and temperature
- Memory utilization
- Disk I/O and space
- Network interface statistics
- System load
- Hardware sensors

**Why It Matters:** Critical for monitoring Pi cluster health, especially temperature and throttling.

#### kube-state-metrics

**Purpose:** Kubernetes object state metrics

**Metrics Collected:**

- Pod status and resource usage
- Deployment health and replicas
- Node conditions and capacity
- PersistentVolume status
- ConfigMap and Secret counts

#### UniFi Poller

**Purpose:** Network infrastructure monitoring

- **Version:** v2.38.0
- **Deployment:** ArgoCD-managed (sync-wave: -20)
- **Namespace:** `unipoller`
- **Controller:** 10.0.1.1

**Network Metrics:**

- Device status and uptime
- Port statistics and errors
- Wireless client connections
- Bandwidth utilization
- PoE power consumption
- Signal strength and interference

**Documentation:** [UniFi Poller Guide](../applications/unipoller.md)

#### SNMP Exporter

**Purpose:** Synology NAS monitoring

- **Version:** v0.31.0
- **Deployment:** ArgoCD-managed (part of kube-prometheus-stack)
- **Namespace:** `default`
- **Target:** Synology DS925+ at 10.0.1.204

**Storage Metrics:**

- Disk health and temperature
- Volume capacity and usage
- RAID status
- iSCSI target statistics
- Network interface statistics
- System resource utilization

**Documentation:** [SNMP Exporter Guide](../applications/snmp-exporter.md)

## Metrics Collection

### Scrape Configuration

Prometheus is configured to scrape metrics from multiple sources:

| Target | Interval | Purpose |
|--------|----------|---------|
| UniFi Poller | 20s | Network metrics |
| SNMP Exporter | 30s | NAS storage metrics |
| Node Exporter | 30s | Hardware metrics |
| kubelet | 30s | Container metrics |
| API Server | 30s | Control plane API |
| etcd | 30s | Control plane datastore |
| Controller Manager | 30s | Control plane controllers |
| Scheduler | 30s | Control plane scheduling |
| kube-proxy | 30s | Network proxy |
| kube-state-metrics | 30s | K8s objects |
| CoreDNS | 30s | DNS metrics |

### Storage and Retention

**Prometheus Storage:**

- **Size:** 50Gi
- **Backend:** Synology NAS via iSCSI
- **Storage Class:** `synology-iscsi-retain`
- **Retention Policy:** Configured for long-term storage

**PVC Details:**

```bash
kubectl get pvc -n default | grep prometheus
```

## Dashboards

### Pre-Installed Grafana Dashboards

The kube-prometheus-stack includes comprehensive dashboards:

**Cluster-Level:**

- Kubernetes Cluster Overview
- Cluster Resource Usage
- Namespace Resource Usage
- Persistent Volumes

**Node-Level:**

- Node Exporter Full
- Node Resource Usage per Namespace
- Nodes Dashboard
- Node Temperature (critical for Pis!)

**Application-Level:**

- Deployment Status
- StatefulSet Status
- Pod Resource Usage
- Container Resource Usage

**Infrastructure:**

- API Server Performance
- etcd Metrics
- Controller Manager Metrics
- Scheduler Metrics
- kube-proxy Metrics
- CoreDNS Metrics

**Network:**

- Network I/O Pressure
- UniFi Network Performance (custom)

### Creating Custom Dashboards

1. Access Grafana UI
2. Create new dashboard
3. Add panels with PromQL queries
4. Save dashboard
5. Export as JSON
6. Commit to git for version control

## Alerting

### Prometheus Alert Rules

Alert rules are defined using PrometheusRule CRDs:

```yaml
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: example-alert
  namespace: default
  labels:
    # NOT OPTIONAL. Prometheus's ruleSelector matches on this label.
    # Without it the rule is created without error and never loads.
    release: kube-prometheus-stack
spec:
  groups:
  - name: example
    rules:
    - alert: HighPodMemory
      expr: container_memory_usage_bytes > 1e9
      for: 5m
```

:::danger The `release` label is load-bearing
Prometheus is configured with `ruleSelector: matchLabels: {release: kube-prometheus-stack}`. A PrometheusRule **without** that label is accepted by the API server, appears in `kubectl get prometheusrule`, reports no error anywhere, and is **never loaded**. Every alert inside it silently does not exist.

This has bitten the cluster three times and cost a 16-day undetected backup outage. It is now enforced in CI — see [Making dormant rules impossible](#making-dormant-rules-impossible).
:::

### Custom PrometheusRule Alerts

As of 2026-12-19, Prometheus loads **287 alert rules** from 54 PrometheusRules: 141 from the kube-prometheus-stack defaults and **146 custom** in the 21 PrometheusRules below.

| PrometheusRule (namespace) | Alerts | Scope |
|----------------|--------|-------|
| `storage-alerts` (default) | 18 | Node filesystem space and inodes, PV capacity and prediction, Synology disks, RAID, temperatures, power |
| `blackbox-exporter-alerts` (default) | 12 | Endpoint availability, SSL expiry, latency |
| `istio-ambient-alerts` (default) | 11 | Control plane health, xDS convergence, ztunnel, mesh connections refused |
| `velero-alerts` (default) | 11 | Backup failures, schedule misses, restore validation |
| `pi-cluster-alerts` (default) | 10 | Pi CPU/PCIe/NVMe temperature, undervoltage, PoE draw, cordoned nodes, OOM kills, CPU throttling |
| `argo-workflows-alerts` (argo-workflows) | 8 | Workflow failures, stuck workflows, controller errors |
| `apm-overview-alerts` (default) | 8 | OOMKill, CrashLoop, node CPU/memory/disk, API server |
| `network-alerts` (default) | 8 | Node NIC errors, drops and saturation, interface down, conntrack table |
| `falco-security-alerts` (falco) | 8 | Critical/error events, reverse shells, cryptomining, event and drop rates, Falco down |
| `lan-gateway-alerts` (default) | 7 | Gateway down, config rejected, 5xx/4xx rates, p95 latency |
| `trivy-operator-alerts` (trivy-system) | 7 | CVE increase, per-image outliers, RBAC, compliance, exposed secrets |
| `metallb` (metallb-system) | 6 | Stale or unloaded config, address-pool usage and exhaustion |
| `cloudflared-alerts` (default) | 5 | Tunnel down or degraded, replicas, metrics missing |
| `loki-loki-alerts` (loki) | 5 | Request errors, panics and latency, compactors, canary latency |
| `pvc-mount-monitor-alerts` (synology-csi) | 5 | Read-only or unwritable PVCs, writability prober, monitor down |
| `log-pipeline-alerts` (default) | 4 | Alloy → Loki write failures and pipeline down, ingester errors |
| `uptime-kuma` (uptime-kuma) | 4 | Monitor down, monitor drift from git, cert expiry |
| `argo-events-nats-alerts` (default) | 3 | EventBus stream regressions, stalled consumers, missing metrics |
| `argocd-app-health-alerts` (default) | 3 | Applications not Synced or Healthy |
| `slo-alerts` (default) | 3 | Fast and slow burn rate, error budget exhausted |
| `loki-loki-rules` (loki) | 0 | Recording rules only |

Loki's own LogQL alert rules (the embedded ruler) are separate from these and are not counted here.

### Making dormant rules impossible

On **2026-09-07** an audit compared every PrometheusRule in git against what Prometheus had actually loaded via `/api/v1/rules`. **Seven rules had never evaluated**, some for months:

| PrometheusRule | Dormant since | What was silently missing |
|----------------|---------------|---------------------------|
| `velero-alerts` | 198 days | Backup-failure detection (see the [Velero incident](../applications/velero.md#incident-16-days-of-silent-backup-failure-2026-07-31)) |
| `slo-alerts` | since creation | **The entire SLO burn-rate framework** |
| `pi-cluster-alerts` | since creation | PMIC undervoltage detection — silent-corruption risk |
| `storage-alerts` | since creation | Disk-space prediction, NAS health |
| `blackbox-exporter-alerts` | since creation | Endpoint availability, SSL expiry |
| `network-alerts` | since creation | Interface down, packet loss |
| `log-pipeline-alerts` | since creation | Loki ingestion failures |
| `pvc-mount-monitor` | since creation | Read-only PVC detection |

Fixing them took rule groups from **55 → 71**. The failure mode is entirely silent: nothing logs, nothing errors, and the CRD looks fine.

A warning had already been written in the repo's `REFERENCE.md` **before** six of these were introduced — documentation alone demonstrably did not prevent recurrence. So the check is now a pre-commit hook, `scripts/validate-prometheusrules.sh`, which scans **by content rather than filename** (any file containing `kind: PrometheusRule`, including multi-document files) and fails the commit listing every offender.

```bash
# Creation proves nothing. Always confirm the rule LOADED:
kubectl -n default exec prometheus-kube-prometheus-stack-prometheus-0 \
  -c prometheus -- wget -qO- localhost:9090/api/v1/rules \
  | grep -c '<YourAlertName>'
```

### OOM detection

`KubeContainerOOMKilled` (added 2026-09-21) is the only metric-based OOM coverage on this
cluster. Loki's `OOMKilledDetected` looked like coverage and was not — it greps log **text**,
and a container that is OOM-killed does not log anything; the kernel kills it and the kubelet
records the reason.

```promql
(kube_pod_container_status_last_terminated_reason{reason="OOMKilled"} == 1)
and on (namespace, pod, container)
(increase(kube_pod_container_status_restarts_total[15m]) > 0)
```

:::danger The restart guard is load-bearing — `last_terminated_reason` LATCHES
That metric stays at `1` for as long as it remains the container's last termination reason,
which can be days. Measured on this cluster:

| Query | Series |
|---|---|
| bare `== 1` over `reason=~"Error\|Unknown"` | **52** — terminations days old |
| the same, guarded by recent restarts | **0** |

Without the guard the alert fires once and never clears. That is exactly what made
`CriticalClusterRoleRBACIssues` useless enough to demote to `info` (and, on 2026-11-15, to
replace with a 24h-delta rule).
:::

No `for:` clause: an OOM kill is a discrete event that already happened, so waiting to confirm
it persists only delays the signal.

**Prove a new alert can fire before trusting it.** For this one that meant creating a pod with
a 32Mi limit allocating 200MB, confirming `OOMKilled` with `restarts=1`, and watching the
expression match it in live Prometheus — then confirming it returned to zero once the pod was
removed. A PromQL expression that parses is not an alert that works.

### Prometheus is not the whole picture — check AlertManager

`/api/v1/alerts` on Prometheus shows only **Prometheus-evaluated** rules. Loki's ruler
dispatches straight to AlertManager, so Loki log-based alerts never appear there.

On 2026-09-19 a health check reported "4 warnings" from Prometheus while AlertManager held
**20 active alerts including three criticals**. For a true picture:

```bash
kubectl -n default exec sts/alertmanager-kube-prometheus-stack-alertmanager -c alertmanager -- \
  wget -qO- 'http://localhost:9093/api/v2/alerts?active=true'
```

### Alert design principles

The same audit found **66 alerts firing simultaneously** — a state functionally identical to no alerting at all, because nobody reads a 66-item list. Working it down to **8** produced these rules of thumb, each learned from a specific false positive:

- **Match the threshold to the cadence.** A flat 24h "backup delayed" threshold fired on the *weekly* schedule 6 days out of 7. The backup was fine; the threshold was wrong. An alert that cries wolf 6 days a week recreates the original outage by training people to ignore it.
- **Alert on change or outliers, not on standing state.** `CriticalVulnerabilitiesDetected` fired once per workload with any CRITICAL CVE — 51 permanently-firing alerts describing a condition nobody could clear today. Replaced with a 24h *delta* plus a per-image outlier threshold.
- **A percentage is not harm.** `CPUThrottlingHigh` fired for ~52 days on containers using 3–15% of their limits. CFS accounts in 100ms periods, so a burst wanting a full core for a few milliseconds throttles *regardless of quota size*. The replacement requires high throttling **and** high utilization together.
- **Scope selectors to the thing you mean.** Synology volume alerts matched storage-pool entries as well as volumes; disk-temperature alerts applied spinning-disk thresholds to NVMe, which runs hotter by design.
- **A watcher must not share a failure mode with what it watches.** See the [PVC read-only automation](../storage/pvc-ro-automation.md) dead-man switch.
- **Verify a selector matches real series before trusting a rule.** Four Argo alerts selected `argo_workflows_gauge{status=...}` when the label is `phase`. They reported `health: ok` and sat permanently `inactive` — indistinguishable from "nothing is wrong" — while real workflow failures passed unnoticed. A rule with a wrong label name never errors; it just never fires. See [Argo Workflows alerting](../applications/argo-workflows.md#alerting--a-label-bug-made-four-alerts-inert).
- **Match the function to the metric type.** `increase()` is a counter function; applying it to a gauge yields nonsense. Three of those same rules did, and one derived a 24h *ratio* from a gauge that only counts what exists right now — a number with no history behind it.
- **Alert on coverage, not only on success.** Every Velero alert asked "did the backups run?" and all of them said yes for 135 days while a PVC sat outside their scope entirely. A monitor that only checks whether the configured work succeeded cannot see work that was never configured. See [backup coverage is not backup success](../applications/velero.md#backup-coverage-is-not-backup-success-2026-09-07).

### Common Alert Categories

**Node Alerts:**

- Node down or unreachable
- High CPU usage (&gt;80%)
- High memory usage (&gt;90%)
- Disk space low (&lt;10%)
- Node temperature critical (&gt;75°C for Pi)

**Pod Alerts:**

- Pod crash looping
- Pod restart count high
- Container OOM killed
- Pod pending too long

**Cluster Alerts:**

- API server errors
- etcd performance degradation
- Persistent volume filling up
- Excessive pod evictions

### Routing: the null-receiver trap

:::danger 72% of this cluster's alert rules were silently discarded
Found 2026-09-10. AlertManager's route tree had a **default receiver of `null`** and exactly one meaningful route:

```yaml
route:
  receiver: 'null'          # <-- everything not matched below is DROPPED
  routes:
    - receiver: 'null'
      matchers: [alertname = "Watchdog"]
    - receiver: 'email-critical'
      matchers: [severity = "critical"]
```

Every `severity="warning"` alert fell through to `null` — **174 of 260 rules**. They evaluated correctly, appeared in the Prometheus UI, showed `health: ok`, and reached nobody.

This is nastier than a broken rule. A rule with a bad selector at least sits permanently `inactive`, which looks odd if you check. A correctly-firing rule routed to `null` looks **perfect** from every angle except the inbox.
:::

#### How to check yours

Alert rules by severity, against what the route tree actually matches:

```bash
kubectl -n default exec prometheus-kube-prometheus-stack-prometheus-0 -c prometheus -- \
  wget -qO- http://localhost:9090/api/v1/rules \
  | jq -r '[.data.groups[].rules[] | select(.type=="alerting") | .labels.severity // "none"]
           | group_by(.) | map({sev: .[0], n: length})'
```

Then read the live route tree — not the values file, the running config:

```bash
kubectl -n default exec alertmanager-kube-prometheus-stack-alertmanager-0 -c alertmanager -- \
  wget -qO- http://localhost:9093/api/v2/status | jq -r '.config.original' | sed -n '/^route:/,/^receivers:/p'
```

And confirm delivery actually happens — the counter is per integration:

```bash
... wget -qO- http://localhost:9093/metrics | grep '^alertmanager_notifications_total'
```

A healthy delivery path with a routing gap looks exactly like this: **62 sent, 0 failed** — all of them criticals, with every warning discarded upstream.

#### Which receiver will a given alert use?

The decisive check. AlertManager reports the receiver assignment per alert:

```bash
... wget -qO- 'http://localhost:9093/api/v2/alerts?filter=severity%3D%22warning%22' \
  | jq -r '.[] | "\(.labels.alertname) -> \([.receivers[].name] | join(","))"'
```

If that prints `null`, the alert is going nowhere.

#### Current routing

| Severity | Receiver | repeat_interval |
|---|---|---|
| `critical` | `email-critical` | 12h |
| `warning` | `email-warning` | 24h |
| `info`, none | `null` (dropped) | — |

Warnings run at 24h so a persistent one nags daily rather than twice daily. Steady-state volume is roughly **2–4 emails a day**, because `group_by: [namespace, alertname]` collapses the 4× `ImageCriticalVulnerabilitiesHigh` into a single group.

:::tip Routing warnings is only safe once the noise is gone
Doing this while 66 alerts were firing would have been unusable, and is very likely why the null default was there in the first place. The [alert design principles](#alert-design-principles) came first for a reason — they took steady-state firing from 66 to about 8, which is what made warning delivery viable.
:::

### AlertManager Configuration

**Notification Channels:**

- Slack (recommended for homelab)
- Email
- Discord
- Webhook
- PagerDuty

**Configuration:**
Edit AlertManager config in `values.yaml` and apply via ArgoCD.

### Alerts that bypass Prometheus

Two checks post directly to the AlertManager v2 API instead of going through a PrometheusRule,
because the metric they would need either does not exist or is not specific enough.

| Check | Where | Cadence | Alert |
|---|---|---|---|
| `publish-divergence-check` | CronJob, `argo-workflows` | every 30 min | `PublishPipelineStale` |
| `remediator-deadman` | CronJob, `default` | every 6 h | emails directly via SMTP |

**`publish-divergence-check`** (added 2026-10-27) asks GitHub for `main`'s HEAD of the
lifeonabike repo, then asks the registry whether an image exists for that short SHA. Missing,
and older than a 20-minute grace window, means the pipeline has not delivered.

It exists because `ArgoWorkflowFailed` structurally cannot catch two cases — a pipeline that
is **broken but idle** (nothing merges, so nothing builds, so nothing fails), and a **dead
webhook or sensor** (the merge happens but no workflow is created). In both, there is no
failed workflow to alert on. Divergence covers them and ordinary build failures alike.

It posts rather than exporting a metric because `argo_workflows_gauge` carries only a `phase`
label and no per-workflow identity: a PromQL rule could not distinguish a stale pipeline from
an ordinary build failure, and a long-lived stale condition would hold `ArgoWorkflowFailed`
permanently firing, masking the next genuine failure.

:::note `severity: info` is dropped here
AlertManager routes `info` to the **null receiver**. Only `warning` and `critical` reach
email. `PublishPipelineStale` is `warning` deliberately — the site still serves, it is just
stale.
:::

## Key Metrics for Raspberry Pi Cluster

### Critical Metrics to Monitor

#### Temperature

**Why:** Raspberry Pis throttle at high temperatures

```promql
node_hwmon_temp_celsius
```

**Alert Threshold:** &gt; 70°C (warning), &gt; 75°C (critical)

#### CPU Throttling

**Why:** Indicates thermal or power issues

```promql
node_cpu_frequency_hertz / node_cpu_scaling_frequency_max_hertz < 0.9
```

#### Memory Pressure

**Why:** 16GB RAM per node can fill up quickly

```promql
(1 - (node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes)) * 100
```

**Alert Threshold:** &gt; 85% (warning), &gt; 90% (critical)

#### NVMe Health

**Why:** Monitor SSD wear and health

```promql
node_disk_io_time_seconds_total
node_disk_read_bytes_total
node_disk_write_bytes_total
```

#### Network Performance

**Why:** Ensure cluster communication is healthy

```promql
rate(node_network_receive_bytes_total[5m])
rate(node_network_transmit_bytes_total[5m])
```

### Cluster-Wide Metrics

#### Pod Distribution

```promql
count by (node) (kube_pod_info)
```

**Purpose:** Ensure even workload distribution

#### Resource Requests vs Limits

```promql
sum(kube_pod_container_resource_requests_cpu_cores) / sum(kube_node_status_allocatable_cpu_cores) * 100
```

**Purpose:** Monitor cluster capacity utilization

#### Storage Usage

```promql
kubelet_volume_stats_used_bytes / kubelet_volume_stats_capacity_bytes * 100
```

**Purpose:** Prevent PVC from filling up

## Access Methods

### Prometheus UI

**Port Forward:**

```bash
kubectl port-forward -n default svc/kube-prometheus-stack-prometheus 9090:9090
```

**URL:** `http://localhost:9090`

**Features:**

- PromQL query interface
- Target status page
- Alert rules viewer
- Configuration viewer

### Grafana UI

**Port Forward:**

```bash
kubectl port-forward -n default svc/kube-prometheus-stack-grafana 3000:80
```

**URL:** `http://localhost:3000`

**Login:**

```bash
# Get admin password
kubectl get secret kube-prometheus-stack-grafana -n default \
  -o jsonpath="{.data.admin-password}" | base64 -d
```

### AlertManager UI

**Port Forward:**

```bash
kubectl port-forward -n default svc/kube-prometheus-stack-alertmanager 9093:9093
```

**URL:** `http://localhost:9093`

## GitOps Management

All monitoring components are managed via ArgoCD:

**Sync Waves:**

```
-20: UniFi Poller (metrics collection)
-15: kube-prometheus-stack (monitoring stack)
```

**Auto-Sync:** Enabled with prune and self-heal

**Configuration Changes:**

1. Edit values in `homelab/manifests/base/kube-prometheus-stack/values.yaml`
2. Commit and push
3. ArgoCD automatically syncs within ~3 minutes

## Performance Tuning

### For Raspberry Pi Cluster

**Scrape Intervals:**

- Balance between metric resolution and resource usage
- 20-30s intervals are appropriate for homelab

**Retention:**

- 50Gi provides months of retention
- Adjust based on growth rate

**Cardinality:**

- Be mindful of high-cardinality metrics
- Use recording rules for expensive queries
- Regularly review series count

**Resource Limits:**

- Set appropriate limits for 16GB node memory
- Monitor Prometheus memory usage
- Adjust if OOM occurs

## Implemented Enhancements

### Recently Added

- ✅ **SNMP Monitoring for Synology NAS** (December 2025)
  - Disk health and temperature monitoring
  - Volume capacity and usage tracking
  - RAID status monitoring
  - iSCSI target statistics
  - Network interface statistics
  - Comprehensive Grafana dashboard

## Planned Enhancements

### Recently Completed

- ✅ **Blackbox Exporter** (January 2026)
  - HTTP/HTTPS endpoint monitoring
  - SSL certificate expiration tracking
  - Response time monitoring
  - Grafana dashboard for probe status

### Recently Completed (March 2026)

- ✅ **Log Collector Migration:** Migrated from Promtail (EOL March 2026) to Grafana Alloy, deployed at v1.13.0 and now on **v1.23.0** (chart 1.17.0)
- ✅ **Ingress NGINX Monitoring:** 7 PrometheusRule alerts + dedicated Grafana dashboard (PR #498); retired with ingress-nginx on 2026-11-15 and replaced by the LAN gateway's alerts and dashboard
- ✅ **Trivy Compliance Reporting:** Weekly CronJob posting compliance summaries to AlertManager (PR #494)
- ✅ **Loki Log-Based Alerting:** 9 LogQL alert rules via embedded ruler (PR #489)

### Coming Soon

- **Daily health report summaries** (push notifications are done: ntfy since 2026-11-05, alongside email)

## Troubleshooting

### Common Issues

**Prometheus High Memory:**

- Check cardinality: `curl localhost:9090/api/v1/status/tsdb`
- Review scrape configuration
- Adjust retention settings

**Missing Metrics:**

- Verify ServiceMonitor exists
- Check Prometheus targets page
- Review pod logs

**Grafana Connection Issues:**

- Verify datasource configuration
- Check Prometheus service endpoint
- Review Grafana logs

### Useful Commands

```bash
# Check monitoring pods
kubectl get pods -n default | grep prometheus

# View Prometheus config
kubectl get prometheus -o yaml

# List all ServiceMonitors
kubectl get servicemonitor -A

# Check PrometheusRules
kubectl get prometheusrule -A

# Verify metrics endpoint
kubectl exec -n default prometheus-kube-prometheus-stack-prometheus-0 -c prometheus -- \
  wget -qO- http://TARGET:PORT/metrics | head -20
```

## Related Documentation

- [kube-prometheus-stack Application Guide](../applications/kube-prometheus-stack.md)
- [UniFi Poller Application Guide](../applications/unipoller.md)
- [Storage Configuration](../storage/synology-csi.md)
- [Troubleshooting Guide](../troubleshooting/monitoring.md)

---

**Last Updated:** 2026-12-19
