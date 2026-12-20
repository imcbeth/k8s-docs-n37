---
title: "kube-prometheus-stack"
description: "Complete monitoring stack with Prometheus, Grafana, and AlertManager"
---

# kube-prometheus-stack

The kube-prometheus-stack is a comprehensive monitoring solution that includes Prometheus, Grafana, AlertManager, and various exporters for Kubernetes cluster monitoring.

## Overview

- **Namespace:** `default`
- **Helm Chart:** `prometheus-community/kube-prometheus-stack`
- **Chart Version:** `96.9.0` (as of 2026-12-19, verified against the cluster; Renovate PR #1341). 95 brought Grafana chart 15, which refuses to render with `REQ_USERNAME`/`REQ_PASSWORD` sidecar overrides (we set none) and reloads dashboards through a script with k8s-sidecar 2.18.0; 96 makes Alertmanager distroless by default, not applied here because our values pin `quay.io/prometheus/alertmanager:v0.35.1`; 96.9.0 only adds optional Thanos-sidecar Gateway API routes. The 94 major is the bundled node-exporter chart 6.0: its default filesystem-collector flags moved from `extraArgs` to `defaultArgs`, and `extraArgs` is appended after them. Put only *additional* flags in `prometheus-node-exporter.extraArgs`; copying the defaults there passes them twice and node-exporter will not start. Override `defaultArgs` to change a default. Three chart-major bumps in quick succession: 87→89 (PR #854) and 89→90 (PR #873), both on 2026-09-06/07. Running images (2026-12-19): prometheus-operator `v0.96.0`, prometheus `v3.17.0`, alertmanager `v0.35.1`, grafana `13.4.0-distroless`, k8s-sidecar `2.18.0`, kube-state-metrics `v2.21.0`, node-exporter `v1.13.1-distroless`; thanos is in the chart but **not deployed** — see below. Chart v87 upgrade path requires the `crds.upgradeJob` — see Deployment Notes below for the Gatekeeper-compatible values.
- **App Version:** `v0.96.0` (prometheus-operator)
- **Deployment:** Managed by ArgoCD
- **Sync Wave:** `-15` (after UniFi Poller at -20, before Loki at -12)

## Components

### Prometheus

**Purpose:** Time-series database for metrics collection and storage

- **Version:** v3.17.0
- **Replicas:** 1
- **Storage:** 50Gi persistent volume (Synology iSCSI)
- **Retention:** 30 days (`retention: 30d`, no size cap)
- **Scrape Interval:** 30s default; some targets override it

**Service Endpoints:**

- Internal: `kube-prometheus-stack-prometheus.default:9090`
- Prometheus UI: `http://kube-prometheus-stack-prometheus.default:9090`

### Grafana

**Purpose:** Metrics visualization and dashboarding

- **Version:** `13.4.0` (`grafana/grafana:13.4.0-distroless`; probes on `/healthz` since chart 93.11.1)
- **Replicas:** 1
- **Authentication:** Admin credentials stored in secret
- **Datasource:** Pre-configured Prometheus datasource
- **Dashboards:** Comprehensive Kubernetes monitoring dashboards included
- **Deployment Strategy:** Recreate (prevents Multi-Attach errors with ReadWriteOnce PVC)
- **Storage:** 5Gi persistent volume (Synology iSCSI)

**Service Endpoint:**

- Internal: `kube-prometheus-stack-grafana.default:80`

### AlertManager

**Purpose:** Alert routing and notification management

- **Version:** v0.35.1 (pinned in values; the chart's distroless default is not used)
- **Replicas:** 1
- **Configuration:** routing and receivers in the chart values (`alertmanager.config`); alert rules come from PrometheusRule CRDs

**Service Endpoint:**

- Internal: `kube-prometheus-stack-alertmanager.default:9093`

### Additional Components

**Prometheus Operator:**

- Manages Prometheus, AlertManager, and related resources
- Handles PrometheusRule and ServiceMonitor CRDs

**kube-state-metrics:**

- Exposes Kubernetes object state as Prometheus metrics
- Monitors deployments, pods, nodes, and other K8s resources

**Node Exporter (DaemonSet):**

- Runs on all 5 Raspberry Pi nodes
- Collects hardware and OS metrics
- CPU, memory, disk, network statistics
- **Network Mode:** `hostNetwork: false`, `hostPID: true`
  - Uses pod network for connectivity (avoids Calico CNI routing issues)
  - Retains host PID namespace for process metrics

## Storage Configuration

### Prometheus Data

**Persistent Volume:**

```yaml
storageSpec:
  volumeClaimTemplate:
    spec:
      storageClassName: synology-iscsi-retain
      accessModes: ["ReadWriteOnce"]
      resources:
        requests:
          storage: 50Gi
```

**PVC Name:** `prometheus-kube-prometheus-stack-prometheus-db-prometheus-kube-prometheus-stack-prometheus-0`

**Status:** Bound to Synology NAS via iSCSI
**Retention Policy:** Retained on deletion (critical metrics data)

## Prometheus Scrape Targets

### Infrastructure Targets

```yaml
# UniFi Network Monitoring
- job_name: 'unpoller'
  targets: ['unifi-poller.unipoller:9130']
  scrape_interval: 20s

# Kubernetes Metrics
- kubelet (all nodes)
- kube-apiserver
- coredns
# Note: kube-controller-manager, kube-etcd, kube-proxy, kube-scheduler disabled
# These components bind to localhost in kubeadm and are unreachable

# Node Metrics
- node-exporter (DaemonSet on all 5 Pi nodes)

# Application Metrics
- kube-state-metrics
```

### Custom Scrape Configurations

Additional scrape configs can be added via `additionalScrapeConfigs` in the values file.

## Resource Allocation

### Prometheus

```yaml
resources:
  requests:
    cpu: 100m
    memory: 1536Mi
  limits:
    cpu: 1000m
    memory: 3Gi   # allowed by the Prometheus-only Gatekeeper constraint
```

:::warning Size Prometheus from RSS, not working set
`container_memory_working_set_bytes` includes TSDB page cache, which grows into whatever the
limit allows and is reclaimed under pressure. On 2026-12-19 the working set peaked at 2040Mi
under a 2Gi limit. That looked like memory pressure, so the limit went to 3Gi (homelab #1346
for the Gatekeeper constraint, then #1347). Within 20 hours the working set reached 2843Mi,
while **RSS** (`container_memory_rss`, what Prometheus needs) peaked at 1219Mi, against
1449Mi over the previous 30 days. There were no OOM events at any point.

So the request went back to 1536Mi (#1351), covering RSS. The 3Gi limit stays as page-cache
headroom, which helps query speed and costs nothing that isn't reclaimable. VPA also sizes
from the working set, so treat its Prometheus memory target as an upper bound.
:::

3Gi is above the general 2Gi container cap, so the policy went in before the limit, so the
restarted pod could not be rejected. See [Gatekeeper](./gatekeeper.md#k8scontainerlimits).

### Grafana

```yaml
resources:
  requests:
    cpu: 100m
    memory: 128Mi
  limits:
    cpu: 200m
    memory: 256Mi
```

### Grafana Sidecars (k8s-sidecar)

```yaml
resources:
  requests:
    cpu: 10m
    memory: 64Mi
  limits:
    cpu: 100m
    memory: 256Mi
```

:::note Sidecar Memory (2026-02-07)
Grafana sidecars (grafana-sc-dashboard, grafana-sc-datasources) watch ConfigMaps across many namespaces. The original 64Mi limit caused OOMKills. Increased to 256Mi for stability.
:::

### CPU throttling: why `CPUThrottlingHigh` is disabled (2026-09-07)

The upstream `CPUThrottlingHigh` rule had been firing continuously for **~52 days** across node-exporter, unifi-poller and the Grafana dashboard sidecar. Those containers were throttled on **51–78%** of CFS periods while using only **3–15% of their CPU limits**.

Raising the limits helped real performance — node-exporter scrape time dropped **801ms → 205ms**:

| Container | Old limit | New limit |
|---|---|---|
| node-exporter | 100m | 300m |
| grafana sidecar | 100m | 200m |
| unifi-poller | 100m | 200m |

But throttling only moved **51% → 29%**, because the metric doesn't measure what the alert implies. CFS accounts CPU in **100ms periods**; a process that wants a full core for a few milliseconds is throttled in that period *regardless of how large the quota is*. Clearing the 25% threshold would need a ~1000m limit on a process averaging 14m — reserving a whole core to silence an alert.

So the upstream rule is disabled and replaced with one that requires throttling **and** saturation together:

```yaml
# values.yaml
defaultRules:
  disabled:
    CPUThrottlingHigh: true
```

```yaml
# pi-cluster-alerts.yaml — fires only when the limit is genuinely too low
- alert: CPUThrottlingHighSaturated
  expr: |
    (throttled_periods / total_periods > 0.25)
    and on (namespace, pod, container)
    (cpu_usage / cpu_limit > 0.5)
  for: 30m
```

**Reading it:** high throttling with *low* utilization is normal burst behaviour on this cluster and is not actionable. High throttling with *high* utilization means the limit is actually constraining work — raise it.

### Node Exporter (per node)

```yaml
resources:
  requests:
    cpu: 100m
    memory: 64Mi
  limits:
    cpu: 200m
    memory: 128Mi
```

## Chart-major upgrades: CRD upgradeJob + Gatekeeper

Chart-minor bumps within a major line (e.g., 87.x → 87.y) are handled by ArgoCD auto-sync and reach steady state in seconds. **Chart-major bumps require the CRD upgradeJob** — historically we had to run `kubectl apply --server-side` for the 10 monitoring.coreos.com CRDs before the operator would start.

The 2026-07-16 bump 86.3.2 → 87.16.1 (prometheus-operator v0.91.0 → v0.92.1) introduced the reusable path:

```yaml
crds:
  enabled: true
  upgradeJob:
    enabled: true
    forceConflicts: true              # take SSA field ownership from existing CRDs
    resources:                        # Gatekeeper require-resource-limits
      requests:
        cpu: 25m
        memory: 64Mi
      limits:
        cpu: 200m
        memory: 128Mi
    podLabels:                        # Gatekeeper require-labels
      app.kubernetes.io/name: kube-prometheus-stack-crds-upgrade
```

All three keys are required on this cluster:

- **`upgradeJob.enabled: true`** — chart creates a PreSync Job that kubectl-applies the new CRDs before the operator starts.
- **`forceConflicts: true`** — needed to take SSA field-ownership from CRDs installed by the previous chart version.
- **`resources`** — Gatekeeper's `require-resource-limits` constraint denies pod creation without CPU limits. Without this, the Job creation is denied with `admission webhook "validation.gatekeeper.sh" denied the request: [require-resource-limits] Container <kubectl> does not have a CPU limit set`. The Job retries every ~20s indefinitely.
- **`podLabels`** — Gatekeeper's `require-labels` constraint. Without `app.kubernetes.io/name` on the pod template, admission is denied at the second gate.

**Reference PRs** (homelab): #820 (initial enable), #821 (resources), #822 (podLabels). After the second fix landed, the CRD upgrade Job completed in ~20s and every subsequent chart-minor bump (87.19.0, 87.19.1) has been zero-intervention.

**Verification pattern** for future chart-major bumps:

```bash
# Watch the upgradeJob pod
kubectl get job -n default kube-prometheus-stack-crds-upgrade
kubectl logs -n default -l job-name=kube-prometheus-stack-crds-upgrade --tail=50

# Verify the operator is on the new version
kubectl get deploy -n default kube-prometheus-stack-operator \
  -o jsonpath='{.spec.template.spec.containers[0].image}{"\n"}'
```

## The certgen image pin must stay >= 1.11.0

`manifests/base/kube-prometheus-stack/values.yaml` pins the admission-webhook certgen image:

```yaml
prometheusOperator:
  admissionWebhooks:
    patch:
      image:
        registry: ghcr.io
        repository: jkroepke/kube-webhook-certgen
        tag: 1.11.0
```

### Thanos is pinned but not deployed

`values.yaml` carries a thanos tag in two places — `prometheusOperator.thanosImage`
and `thanosRuler.thanosRulerSpec.image` — and Renovate keeps both current
(`v0.42.5` as of PR #1103). **Neither has anywhere to land:**

```bash
kubectl get prometheus -n default -o jsonpath='{.items[0].spec.thanos}'   # empty
kubectl get pod -A -o json | jq '[.items[].spec.containers[] | select(.image | test("thanos"))] | length'   # 0
```

Thanos sidecar and Thanos Ruler are both disabled, so those bumps are no-ops
that keep an unused value from going stale. Harmless, but worth knowing before
spending time verifying that a "thanos upgrade" took effect — there is nothing to
verify.

Chart **92.13.1** added a new value, `secretType: kubernetes.io/tls`, which makes the certgen
Job pass `--secret-type`. That flag exists only in `kube-webhook-certgen` **1.11.0 or newer**
— the chart's own comment says so.

Our values previously pinned `registry.k8s.io/ingress-nginx/kube-webhook-certgen:v1.6.9`, a
stale copy of a long-superseded chart default. The chart has defaulted to the `jkroepke` repo
since at least 92.10.1, so the pin was wrong by **both repo and version** — it simply stayed
silent until something passed the new flag.

The 92.10.1 → 92.13.1 bump on 2026-10-24 then failed as:

```
Error: unknown flag: --secret-type
```

The PreSync hook CrashLooped five times and held **all 92 kube-prometheus-stack resources
`OutOfSync`** behind it.

:::warning The application still reported `Healthy` throughout
Prometheus, Grafana, Alertmanager and the operator were all running fine, so health stayed
green while the chart upgrade was entirely stalled. Neither `sync` nor `health` surfaced the
cause — it came from `status.operationState.message` and the hook pod's logs.
:::

Once the image was corrected, certgen performed the secret migration itself:

```
msg="migrating secret to type kubernetes.io/tls" secret="kube-prometheus-stack-admission"
msg="successfully migrated secret"
```

The resulting Secret is `kubernetes.io/tls` carrying both the new `ca.crt` / `tls.crt` /
`tls.key` **and** the legacy `ca` / `cert` / `key` entries, exactly as the chart documents.
Secret *type* is immutable in Kubernetes, so the migration is a delete-and-recreate — which is
why it needs the `delete` verb on that specific secret name in the Role, and why pre-creating
the Secret yourself is not a workaround.

Setting `secretType: ""` keeps the previous Opaque secret and avoids the flag entirely, which
is the documented escape hatch if an older certgen image ever has to be used.

## Deployment via ArgoCD

The stack is deployed using GitOps through ArgoCD with a multi-source configuration:

**Application Manifest:** `manifests/applications/kube-prometheus-stack.yaml`

```yaml
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: kube-prometheus-stack
  namespace: argocd
  annotations:
    argocd.argoproj.io/sync-wave: "-15"
spec:
  project: infrastructure
  sources:
    - repoURL: https://prometheus-community.github.io/helm-charts
      chart: kube-prometheus-stack
      targetRevision: 81.5.0
      helm:
        valueFiles:
          - $values/manifests/base/kube-prometheus-stack/values.yaml
    - repoURL: git@github.com:imcbeth/homelab.git
      path: manifests/base/kube-prometheus-stack
      targetRevision: HEAD
      ref: values
  destination:
    server: https://kubernetes.default.svc
    namespace: default
  syncPolicy:
    automated:
      prune: true
      selfHeal: true
    syncOptions:
      - CreateNamespace=true
      - ServerSideApply=true
      - RespectIgnoreDifferences=true
  ignoreDifferences:
    - group: ""
      kind: Secret
      name: kube-prometheus-stack-grafana
      jqPathExpressions:
        - .data["admin-password"]
    - group: apps
      kind: Deployment
      name: kube-prometheus-stack-grafana
      jqPathExpressions:
        - .spec.template.metadata.annotations["checksum/secret"]
```

**Key Features:**

- **Multi-source:** Combines Helm chart from upstream with local values
- **ServerSideApply:** Required for large CRD-heavy charts
- **Auto-sync:** Automatically deploys configuration changes from git

## Grafana Dashboards

### Pre-installed Dashboards

The stack includes numerous dashboards for comprehensive monitoring:

**Cluster Monitoring:**

- Kubernetes Cluster Overview
- Node Resource Usage
- Namespace Resource Usage
- Pod Resource Usage

**Component Monitoring:**

- etcd Metrics
- API Server Performance
- Controller Manager Metrics
- Scheduler Metrics
- CoreDNS Metrics

**Infrastructure:**

- Node Exporter Full
- Persistent Volumes Usage
- Network I/O Pressure

**Application:**

- Deployment Status
- StatefulSet Status
- DaemonSet Status

### Custom Dashboards

Additional dashboards can be added via:

1. Grafana UI (exported as JSON)
2. ConfigMaps with dashboard JSON
3. Grafana dashboard provisioning

## AlertManager Configuration

### Alert Rules

PrometheusRule CRDs define alerting rules:

**Default Rule Groups:**

- Node health alerts
- Pod crash alerts
- Resource utilization warnings
- Persistent volume alerts
- API server alerts

**Custom Alert Rules:**

Additional PrometheusRule resources deployed:

- **Blackbox Exporter Alerts**: Endpoint monitoring, SSL certificate expiry (see [Blackbox Exporter](./blackbox-exporter.md))
- **Velero Alerts**: Backup failure detection, storage location health (see [Velero](./velero.md))

### Notification Channels

#### SMTP Email Notifications (Configured)

**Date Implemented:** 2025-12-27

AlertManager sends critical and warning alerts by SMTP email through Gmail, and pushes the same alerts to the ntfy phone app (see [ntfy push notifications](#ntfy-push-notifications) below). The example below shows the email part, trimmed:

**Configuration:**

```yaml
alertmanager:
  config:
    global:
      smtp_from: 'alertmanager@n37.ca'
      smtp_smarthost: 'smtp.gmail.com:587'
      smtp_auth_username: 'imcbeth1980@gmail.com'
      smtp_auth_password_file: '/etc/alertmanager/secrets/alertmanager-smtp-credentials/smtp_password'
      smtp_require_tls: true

    route:
      receiver: 'null'
      routes:
        - receiver: 'null'
          matchers:
            - alertname = "Watchdog"
        - receiver: 'email-critical'
          matchers:
            - severity = "critical"

    receivers:
      - name: 'email-critical'
        email_configs:
          - to: 'imcbeth1980@gmail.com'
            headers:
              Subject: '[CRITICAL] {{ .GroupLabels.alertname }} - K8s Homelab'
            html: |
              <!DOCTYPE html>
              <html>
              <head>
                <style>
                  body { font-family: Arial, sans-serif; }
                  .alert { border-left: 4px solid #d9534f; padding: 10px; margin: 10px 0; background-color: #f2dede; }
                  .summary { font-weight: bold; font-size: 16px; }
                </style>
              </head>
              <body>
                <h2>🚨 Critical Alert - Kubernetes Homelab</h2>
                {{ range .Alerts }}
                <div class="alert">
                  <div class="summary">{{ .Annotations.summary }}</div>
                  <pre style="white-space: pre-wrap; margin: 0;">{{ .Annotations.description }}</pre>
                </div>
                {{ end }}
              </body>
              </html>
```

**Alert Routing:**

- **Critical severity** → `email-critical`: email plus an ntfy push at priority 5; repeats every 12h
- **Warning severity** → `email-warning`: email plus an ntfy push at priority 3; repeats every 24h. Until 2026-09-10 warnings fell through to `null` and were silently dropped
- **Info severity** → `null`, on purpose (capacity and drift signals, read on dashboards); the route exists so the decision is explicit
- **Watchdog** → `null` (heartbeat alert, not actionable)
- Alerts are grouped by `namespace` and `alertname`

**SMTP Credentials:**

Stored as a SealedSecret (`manifests/base/kube-prometheus-stack/alertmanager-smtp-sealed.yaml`, which unseals to the `alertmanager-smtp-credentials` Secret):

```bash
# Fields:
#   - smtp_username: Gmail address
#   - smtp_password: Gmail app password (2FA required)
```

**Secret Mount:**

```yaml
alertmanagerSpec:
  secrets:
    - alertmanager-smtp-credentials
    - alertmanager-ntfy
```

#### ntfy Push Notifications

Both email receivers also push to the ntfy phone app through ntfy.sh, so a Gmail problem does not mean silence. Alertmanager v0.35 has no native ntfy receiver, so each uses a `webhook_configs` entry with ntfy's own templating (`tpl=yes`):

```yaml
webhook_configs:
  - url_file: '/etc/alertmanager/secrets/alertmanager-ntfy/url_warning'   # url_critical for criticals
    send_resolved: false
    max_alerts: 5
```

- **The topic is private.** The whole URL, including the topic, the title, priority, tags and the message template, is in the `alertmanager-ntfy` SealedSecret (`url_critical`, `url_warning`). Alertmanager reads the file on each send, so a re-sealed URL takes effect without a reload.
- **One line per alert.** The message template sends each alert's `summary` and namespace, a `+N more` line when Alertmanager truncated the group, and "Details by email." Descriptions are not sent: they run to 1,196 characters, and on 2026-12-17 five grouped alerts went over ntfy.sh's 4,096-byte limit, so the push was refused with HTTP 400 and not retried. The worst case now is about 923 bytes.
- **Changing the template** without ever printing the URL: `scripts/ntfy-template-reseal.py` in the homelab repo reads the live secret, swaps only the message parameter, can send a worst-case test push (`--test`), and re-seals (`--write`).

**Email Template Features:**

- HTML-formatted emails with alert styling
- Custom subject line with alert name
- Alert summary and description
- Grouped by namespace and alertname

**Testing:**

```bash
# Create test alert (fires immediately)
cat > /tmp/test-alert.yaml <<EOF
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: test-email-alert
  namespace: default
  labels:
    release: kube-prometheus-stack  # Required for Prometheus to pick up
    prometheus: kube-prometheus
    role: alert-rules
spec:
  groups:
  - name: test
    interval: 30s
    rules:
    - alert: TestEmailAlert
      expr: vector(1)
      for: 1m
      labels:
        severity: critical
      annotations:
        summary: "Test email notification"
        description: "This is a test alert to verify SMTP delivery."
EOF

kubectl apply -f /tmp/test-alert.yaml

# Wait 2-3 minutes for email
# Check AlertManager UI: http://localhost:9093 (port-forward)

# Cleanup
kubectl delete -f /tmp/test-alert.yaml
```

**Troubleshooting:**

```bash
# Check AlertManager logs for SMTP errors
kubectl logs -n default -l app.kubernetes.io/name=alertmanager | grep -i smtp

# Verify secret is mounted
kubectl exec -n default alertmanager-kube-prometheus-stack-alertmanager-0 -- \
  ls -la /etc/alertmanager/secrets/alertmanager-smtp-credentials/

# Port-forward to AlertManager UI
kubectl port-forward -n default svc/kube-prometheus-stack-alertmanager 9093:9093
# Navigate to http://localhost:9093 to see active alerts and routing
```

#### Other Notification Channels (Available)

AlertManager supports additional notification channels (not yet configured):

- Slack
- PagerDuty
- Discord
- Webhook
- Microsoft Teams

## Monitoring the Raspberry Pi Cluster

### Node-Specific Metrics

With 5 Raspberry Pi 5 nodes, monitor:

**Hardware:**

- CPU temperature (important for Pi thermal management)
- CPU throttling events
- Memory pressure
- NVMe SSD health and I/O
- Network interface statistics

**Resource Usage:**

- Per-node CPU utilization
- Memory usage across nodes
- Disk space on NVMe drives
- Pod distribution across nodes

### Example Queries

**Node CPU Usage:**

```promql
100 - (avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100)
```

**Node Memory Usage:**

```promql
(1 - (node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes)) * 100
```

**Node Temperature:**

```promql
node_hwmon_temp_celsius
```

**Pod Count per Node:**

```promql
count by (node) (kube_pod_info)
```

## Accessing Services

### Prometheus UI

**Internal Access:**

```bash
kubectl port-forward -n default svc/kube-prometheus-stack-prometheus 9090:9090
```

Then open: `http://localhost:9090`

### Grafana UI

**Internal Access:**

```bash
kubectl port-forward -n default svc/kube-prometheus-stack-grafana 3000:80
```

Then open: `http://localhost:3000`

**Default Credentials:**

- Username: `admin`
- Password: Stored in secret `kube-prometheus-stack-grafana`

**Retrieve Password:**

```bash
kubectl get secret kube-prometheus-stack-grafana -n default \
  -o jsonpath="{.data.admin-password}" | base64 -d
```

### AlertManager UI

**Internal Access:**

```bash
kubectl port-forward -n default svc/kube-prometheus-stack-alertmanager 9093:9093
```

Then open: `http://localhost:9093`

## Known Issues and Solutions

This section documents common issues encountered with kube-prometheus-stack on Raspberry Pi clusters with Calico CNI, and their solutions.

### Issue 1: Node-Exporter Scraping Failures

**Date Resolved:** 2025-12-26
**Severity:** High (affects all node monitoring)

**Symptoms:**

- Prometheus can only scrape 1 out of 5 node-exporter instances
- Error: `Get "http://10.0.10.x:9100/metrics": context deadline exceeded`
- Targets show "down" status for most nodes
- Fresh curl pods CAN reach node-exporters, but Prometheus pod CANNOT

**Root Cause:**
Node-exporter was configured with `hostNetwork: true`, which binds it to the node's IP address (10.0.10.x). When Prometheus (a regular pod in the Calico pod network) tries to connect to these node IPs, Calico's CNI routing fails due to:

- Reverse path filtering on host network interfaces
- CNI limitations when pods connect to hostNetwork pods via node IPs
- Routing asymmetry between pod network and host network

**Solution:**
Changed node-exporter configuration to use pod network instead of host network:

```yaml
prometheus-node-exporter:
  hostNetwork: false  # Changed from true
  hostPID: true       # Kept true for process metrics
```

**Why This Works:**

- node-exporter doesn't actually need `hostNetwork` for most metrics
- `hostPID: true` provides access to host process information
- Using pod network (Calico) allows Prometheus to reach all node-exporters via pod IPs (192.168.x.x)
- Maintains full metrics collection capability

**Result:**

- All 5 node-exporters now show "UP" status in Prometheus
- Complete metrics collection from all nodes
- No performance impact

**Related PRs:**

- homelab#72: Disable hostNetwork for node-exporter to fix Prometheus scraping

---

### Issue 2: Grafana Multi-Attach PVC Errors

**Date Resolved:** 2025-12-26
**Severity:** Medium (prevents ArgoCD updates)

**Symptoms:**

- ArgoCD sync fails when updating Grafana
- Error: `Multi-Attach error for volume "pvc-xxx" Volume is already used by pod(s) kube-prometheus-stack-grafana-xxx`
- Grafana pod stuck in Pending state during updates
- Old pod still running, new pod can't start

**Root Cause:**
Grafana uses a ReadWriteOnce (RWO) PVC for dashboard storage. The default RollingUpdate deployment strategy tries to:

1. Create new pod BEFORE terminating old pod
2. New pod attempts to mount the RWO PVC
3. PVC is still attached to old pod
4. Kubernetes rejects the mount → Multi-Attach error

This is a fundamental incompatibility: RWO PVCs can only attach to one pod at a time, but RollingUpdate requires two pods momentarily.

**Solution:**
Changed Grafana deployment strategy to Recreate:

```yaml
grafana:
  deploymentStrategy:
    type: Recreate
    rollingUpdate: null  # Must be null when using Recreate
```

**Why This Works:**

- `Recreate` strategy terminates old pod first
- Waits for PVC to fully detach
- Then creates new pod
- New pod successfully mounts the PVC

**Trade-off:**

- Small downtime during updates (~10-30 seconds)
- Acceptable for Grafana (not a critical real-time service)
- Better than deployment failures requiring manual intervention

**Result:**

- ArgoCD syncs complete successfully
- Clean pod replacements
- No manual intervention required

**Applies To:**
Any deployment using:

- Single replica (replicas: 1)
- ReadWriteOnce PVC
- Examples: LocalStack, future stateful apps

**Related PRs:**

- homelab#73: Set Grafana deployment strategy to Recreate for RWO PVC
- homelab#74: Explicitly set rollingUpdate to null for Grafana Recreate strategy

---

### Issue 3: Control Plane Component Scraping Failures

**Date Resolved:** 2025-12-26
**Severity:** Low (cosmetic errors in Prometheus)

**Symptoms:**

- Prometheus shows scraping errors for:
  - kube-controller-manager: `connection refused on https://10.0.10.214:10257`
  - kube-etcd: `context deadline exceeded on http://10.0.10.214:2381`
  - kube-proxy: `connection refused on http://10.0.10.x:10249`
  - kube-scheduler: `connection refused on https://10.0.10.214:10259`
- Targets permanently show "down" status
- No actual monitoring impact (cluster works fine)

**Root Cause:**
In kubeadm-based Kubernetes clusters, control plane components bind to localhost (127.0.0.1) for security:

- **Security Practice:** Prevents external access to sensitive components
- **Standard kubeadm:** Default configuration for all kubeadm clusters
- **Unreachable:** ServiceMonitors try to scrape via node IPs, but components only listen on localhost

Even if they listened on node IPs, the Calico CNI routing issue (same as node-exporter) would still prevent access.

**Solution:**
Disabled ServiceMonitors for unreachable control plane components:

```yaml
kubeControllerManager:
  enabled: false  # Disabled: binds to localhost in kubeadm

kubeEtcd:
  enabled: false  # Disabled: binds to localhost in kubeadm

kubeProxy:
  enabled: false  # Disabled: binds to localhost in kubeadm

kubeScheduler:
  enabled: false  # Disabled: binds to localhost in kubeadm
```

**Why This Is Correct:**

- **Not losing monitoring:** Cluster health still monitored via:
  - kubelet (monitors node and pod health)
  - kube-apiserver (monitors API server health)
  - kube-state-metrics (monitors all Kubernetes resource states)
- **Standard practice:** Common for homelab kubeadm clusters
- **Alternative is complex:** Would require:
  - Modifying kubeadm configuration to bind to node IPs
  - Opening firewall ports for these services
  - Potentially weakening security posture
  - Risk of breaking cluster during kubeadm upgrades

**Result:**

- Clean Prometheus targets page (no error noise)
- Still have comprehensive cluster monitoring
- Follows best practices for kubeadm homelab clusters

**Related PRs:**

- homelab#75: Disable unreachable control plane ServiceMonitors (controller-manager, etcd, proxy)
- homelab#77: Disable kube-scheduler ServiceMonitor

---

### Issue 4: AlertManager SMTP Configuration and Deployment

**Date Resolved:** 2025-12-27/28
**Severity:** Medium (multiple deployment blockers)

This issue encompasses a series of configuration and deployment challenges encountered while implementing AlertManager SMTP email notifications.

#### Sub-issue 4a: Git-crypt Encrypted Secrets in ArgoCD Kustomization

**Symptoms:**

```
MalformedYAMLError: yaml: control characters are not allowed in File: grafana-secret.yaml
```

**Root Cause:**

- ArgoCD cannot read git-crypt encrypted files
- `kustomization.yaml` included encrypted `grafana-secret.yaml` and `snmp-exporter-secret.yaml`
- Git-crypt files appear as binary/garbled to ArgoCD

**Solution:**

Excluded encrypted secrets from `kustomization.yaml`:

```yaml
# Explicitly list resources to deploy
# Excluded:
#  - values.yaml (used by Helm chart source only)
#  - grafana-secret.yaml (git-crypt encrypted, apply manually)
#  - snmp-exporter-secret.yaml (git-crypt encrypted, apply manually)
resources:
  - blackbox-exporter-alerts.yaml
  - blackbox-exporter-configmap.yaml
  - ...
  - velero-alerts.yaml
```

Git-crypt encrypted secrets must be applied manually: `kubectl apply -f secrets/`

**Related PRs:**

- homelab#154: Exclude git-crypt encrypted secrets from kustomization

---

#### Sub-issue 4b: Control Characters in Base64-Encoded Secrets

**Symptoms:**

```
MalformedYAMLError: yaml: control characters are not allowed
```

When decoding grafana-secret values:

```bash
echo "YWRtaW4K" | base64 -d  # → "admin\n" (includes newline)
```

**Root Cause:**

Base64 values included trailing newlines (`\n`), which are control characters in YAML:

```yaml
data:
  admin-user: YWRtaW4K          # Includes \n
  admin-password: Z3JhZmFuYTEyMwo=  # Includes \n
```

**Solution:**

Re-encoded without trailing newlines:

```bash
echo -n "admin" | base64        # → YWRtaW4=
echo -n "grafana123" | base64   # → Z3JhZmFuYTEyMw==
```

```yaml
data:
  admin-user: YWRtaW4=
  admin-password: Z3JhZmFuYTEyMw==
```

**Related PRs:**

- homelab#153: Fix control characters in grafana-secret base64 values

---

#### Sub-issue 4c: AlertManager smtp_auth_username_file Not Supported

**Symptoms:**

```
level=error msg="Unhandled Error" err="sync \"default/kube-prometheus-stack-alertmanager\" failed: provision alertmanager configuration: failed to initialize from secret: yaml: unmarshal errors:\n  line 4: field smtp_auth_username_file not found in type config.plain"
```

**Root Cause:**

AlertManager only supports:

- `smtp_auth_username`: Plain string (no file reference)
- `smtp_auth_password_file`: File-based reference to mounted secret

There is **NO** `smtp_auth_username_file` option in AlertManager configuration.

**Initial Attempt (Failed):**

```yaml
smtp_auth_username_file: '/etc/alertmanager/secrets/alertmanager-smtp-credentials/smtp_username'
smtp_auth_password_file: '/etc/alertmanager/secrets/alertmanager-smtp-credentials/smtp_password'
```

**Solution:**

Mixed authentication approach:

```yaml
smtp_auth_username: 'imcbeth1980@gmail.com'  # Plain string
smtp_auth_password_file: '/etc/alertmanager/secrets/alertmanager-smtp-credentials/smtp_password'  # File reference
```

**Why This Is Correct:**

- Username is not sensitive (visible in SMTP handshake)
- Password remains protected via file-based secret mount
- Follows AlertManager's supported authentication fields

**Related PRs:**

- homelab#155: Fix AlertManager SMTP auth by using smtp_auth_username (not _file)

**References:**

- [Prometheus AlertManager Configuration](https://prometheus.io/docs/alerting/latest/configuration/)

---

#### Sub-issue 4d: PrometheusRule Label Selector Missing

**Symptoms:**

- PrometheusRule created but not loaded by Prometheus
- Test alert not firing
- Rule not visible in Prometheus UI targets

**Root Cause:**

Prometheus requires specific label selector to pick up PrometheusRule resources:

```yaml
# Missing required label
labels:
  prometheus: kube-prometheus
  role: alert-rules
```

**Solution:**

Added required label:

```yaml
labels:
  release: kube-prometheus-stack  # Required!
  prometheus: kube-prometheus
  role: alert-rules
```

**Verification:**

```bash
# Check if Prometheus picked up the rule
kubectl port-forward -n default svc/kube-prometheus-stack-prometheus 9090:9090
# Navigate to http://localhost:9090/alerts
# Rule should appear in "Firing" state
```

**Applies To:**

All custom PrometheusRule resources:

- Blackbox exporter alerts
- Velero alerts
- Any future custom alert rules

---

### Configuration Best Practices

Based on the above issues, follow these practices for Raspberry Pi clusters with Calico CNI:

**1. Avoid hostNetwork for exporters:**

- Use `hostNetwork: false` with `hostPID: true` or `hostIPC: true` as needed
- Allows pod network connectivity while accessing host resources
- Prevents Calico routing issues

**2. Use Recreate strategy for stateful apps with RWO PVCs:**

- Any app with single replica + ReadWriteOnce PVC
- Set `deploymentStrategy.type: Recreate`
- Set `deploymentStrategy.rollingUpdate: null`
- Accept brief downtime over deployment failures

**3. Disable unreachable kubeadm control plane monitoring:**

- Standard for homelab kubeadm clusters
- Focus monitoring on kubelet, API server, kube-state-metrics
- Don't try to modify kubeadm config for metric access

**4. AlertManager SMTP configuration:**

- Use `smtp_auth_username` (plain string) for username
- Use `smtp_auth_password_file` (file reference) for password
- Mount credentials via `alertmanagerSpec.secrets`
- Never commit credentials in plaintext (use git-crypt)

**5. PrometheusRule label requirements:**

- Always include `release: kube-prometheus-stack` label
- Required for Prometheus to pick up custom alert rules
- Verify rules appear in Prometheus UI after deployment

**6. Git-crypt encrypted secrets with ArgoCD:**

- Exclude encrypted files from `kustomization.yaml`
- Apply encrypted secrets manually: `kubectl apply -f secrets/`
- ArgoCD cannot read git-crypt files

**7. Base64-encode secrets without control characters:**

- Always use `echo -n` to avoid trailing newlines
- Example: `echo -n "value" | base64`
- Trailing newlines cause YAML parsing errors

**8. Test connectivity from Prometheus pod:**

```bash
# Test if Prometheus can reach a target
kubectl exec -n default prometheus-kube-prometheus-stack-prometheus-0 -c prometheus -- \
  wget -q -O - --timeout=5 http://<target-ip>:<target-port>/metrics | head -5
```

---

## Troubleshooting

### Check Component Status

```bash
# All monitoring pods
kubectl get pods -n default | grep prometheus

# Prometheus status
kubectl get prometheus -n default

# ServiceMonitors
kubectl get servicemonitor -n default

# PrometheusRules
kubectl get prometheusrule -n default
```

### View Prometheus Logs

```bash
kubectl logs -n default prometheus-kube-prometheus-stack-prometheus-0 -c prometheus
```

### View Grafana Logs

```bash
kubectl logs -n default deployment/kube-prometheus-stack-grafana
```

### Common Issues

**Prometheus Pod Pending:**

- Check PVC status: `kubectl get pvc -n default`
- Verify Synology CSI driver is running
- Ensure storage class exists

**Grafana Can't Connect to Prometheus:**

- Verify Prometheus service is running
- Check datasource configuration in Grafana

**No Metrics from Node Exporter:**

- Verify DaemonSet is running on all nodes
- Check ServiceMonitor configuration
- Review Prometheus targets page

**High Memory Usage:**

- Review retention settings
- Check scrape interval configuration
- Consider reducing metric cardinality

## Updating the Stack

### Helm Chart Updates

To update to a newer version:

1. Update `targetRevision` in `manifests/applications/kube-prometheus-stack.yaml`
2. Review upstream CHANGELOG for breaking changes
3. Test in a non-production environment if possible
4. Commit and push changes
5. ArgoCD will automatically deploy

### Configuration Changes

To modify stack configuration:

1. Edit `manifests/base/kube-prometheus-stack/values.yaml`
2. Commit and push changes
3. ArgoCD will sync and apply changes

**Note:** Some changes may require pod restarts.

## Migration History

**Date:** 2025-12-25

kube-prometheus-stack was migrated from Helm to ArgoCD GitOps management:

**Changes:**

- Migrated from manual Helm install to ArgoCD-managed
- Preserved existing 50Gi Prometheus PVC (data retained)
- Added ServerSideApply for better CRD handling
- Values file now managed in git
- Auto-sync enabled for automatic updates
- Multi-source configuration for flexibility

**Migration Steps:**

1. Backed up Helm values
2. Uninstalled Helm release (preserved PVCs)
3. Created ArgoCD Application manifest
4. Deployed via ArgoCD
5. Verified all components and data intact

## Performance Considerations

### Raspberry Pi Cluster Optimization

**Resource Limits:**

- Set appropriate CPU/memory limits for Pi constraints
- Monitor for resource contention
- Adjust scrape intervals if needed

**Storage:**

- 50Gi provides adequate retention for homelab
- Monitor disk usage growth
- Consider compression and retention policies

**Cardinality:**

- Be mindful of high-cardinality metrics
- Use recording rules for expensive queries
- Regularly review active series count

## Related Documentation

- [UniFi Poller](./unipoller.md)
- [Monitoring Overview](../monitoring/overview.md)
- [ArgoCD](./argocd.md)
- [Storage Configuration](../storage/synology-csi.md)

---

**Last Updated:** 2026-12-19
