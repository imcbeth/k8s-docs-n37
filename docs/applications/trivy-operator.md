# Trivy Operator

## Production Status

**Status:** ✅ **OPERATIONAL** (Deployed: 2026-01-05)

:::info Resolved: Trivy Operator v0.29.0 Vulnerability Scanning Bug
The v0.29.0 vulnerability scanning bug (where VulnerabilityReports were not created) was resolved in PR #410 by disabling SBOM generation (`sbomGenerationEnabled: false`). Vulnerability scanning is now fully operational with `trivy_image_vulnerabilities` metrics available.
:::

**Current Metrics** (as of 2026-01-12):

| Metric | Count | Change from Initial |
|--------|-------|---------------------|
| Vulnerability Reports | 95 | +18 |
| Images Scanned | 95 | +18 |
| **CRITICAL** Vulnerabilities | **10** | ⬇️ **-81%** |
| **HIGH** Vulnerabilities | **332** | ⬇️ **-56%** |
| **MEDIUM** Vulnerabilities | **1,074** | ⬇️ **-28%** |
| **Total** Vulnerabilities | **~1,416** | ⬇️ **-39%** |

:::tip Vulnerability Remediation Progress
Major vulnerability remediation completed 2026-01-07 through 2026-01-11. See [Trivy Vulnerability Remediation](./trivy-vulnerability-remediation.md) for details on components upgraded and remaining blockers.
:::

**Operational Highlights:**

- ✅ Trivy Operator running stable (since 2026-01-05 deployment)
- ✅ Vulnerability reports generating successfully
- ✅ Prometheus metrics being scraped (60s interval)
- ✅ Grafana dashboard displaying real-time data
- ✅ AlertManager receiving and routing alerts
- ✅ Daily vulnerability database updates active
- ✅ Scan jobs completing within timeout limits

**Alert Status:**

- No exposed secrets detected (ExposedSecretsDetected: inactive)
- Multiple critical vulnerability alerts firing (expected during initial remediation)
- Monitoring integration confirmed working

## Overview

Trivy Operator is a Kubernetes-native security scanning solution that continuously monitors container images, Kubernetes configurations, and cluster compliance. It provides automated vulnerability detection, configuration auditing, and security posture management for the homelab cluster.

## Key Features

- **Container Vulnerability Scanning**: Detects CVEs in container images across all namespaces
- **Configuration Auditing**: Identifies Kubernetes misconfigurations and security issues
- **RBAC Assessment**: Analyzes role permissions for excessive privileges
- **Exposed Secrets Detection**: Scans for leaked credentials in container images
- **Compliance Reporting**: CIS Kubernetes Benchmark and NSA Hardening Guidance compliance

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│ Trivy Operator (1 pod)                                  │
│ - Watches Kubernetes resources                         │
│ - Triggers scans for new/updated workloads             │
│ - Stores scan results as CRDs                          │
└─────────────────────────────────────────────────────────┘
                          ↓
┌─────────────────────────────────────────────────────────┐
│ Trivy Server (StatefulSet)                             │
│ - Vulnerability database (5Gi PVC on Synology)         │
│ - Performs actual scanning operations                   │
│ - Updated daily with latest CVE data                    │
└─────────────────────────────────────────────────────────┘
                          ↓
┌─────────────────────────────────────────────────────────┐
│ Custom Resource Definitions (CRDs)                      │
│ - VulnerabilityReports: CVE findings per image         │
│ - ConfigAuditReports: K8s misconfigurations            │
│ - RBACAssessmentReports: Permission analysis           │
│ - ExposedSecretReports: Leaked credentials             │
│ - ClusterComplianceReports: CIS/NSA compliance         │
└─────────────────────────────────────────────────────────┘
                          ↓
┌─────────────────────────────────────────────────────────┐
│ Monitoring & Alerting                                   │
│ - Prometheus metrics (scraped every 60s)               │
│ - Grafana dashboard (Trivy Security Scanning)          │
│ - PrometheusRule alerts (Critical/High CVEs)           │
└─────────────────────────────────────────────────────────┘
```

## Deployment

Trivy Operator is deployed via ArgoCD using the official Aqua Security Helm chart.

**ArgoCD Application:** `manifests/applications/trivy-operator.yaml`

**Configuration:** `manifests/base/trivy-operator/values.yaml`

**Version:** Helm chart 0.39.0 (app version 0.37.0, as of 2026-12-19 via Renovate PR #1317; scanner image `aquasec/trivy:0.77.0`)

:::note Read the app version from the cluster, not from prose
This line read "chart 0.32.1 (App version 0.29.0)" while the running image was 0.36.1 — Renovate updates the version it manages and leaves surrounding prose alone, so any transcribed app version drifts. The homelab Application manifest had the same rot and now points at the command instead (homelab PR #1110):

```bash
kubectl get deploy -n trivy-system trivy-operator \\
  -o jsonpath='{.spec.template.spec.containers[0].image}'
```

:::

### Resource Configuration

Optimized for Raspberry Pi 5 cluster:

:::note Helm Value Path Gotcha (2026-02-07)
`operator.resources` configures scan job defaults, NOT the operator pod. Use the top-level `resources:` key to set the operator container's own CPU/memory limits.
:::

- **Operator Pod**: 100m CPU request, 500m limit / 256Mi-512Mi memory (set via top-level `resources:` key). **Raised 2026-09-09** from 300m/300Mi after 29 OOMKills in 2 days — see [Resourcing](#resourcing--the-operator-oomkills-quietly-2026-09-09).
- **Trivy Server**: 50m-300m CPU / 64Mi-256Mi memory
- **Scan Jobs**: 50m-500m CPU / 100Mi-500Mi memory per job
- **Concurrent Scans**: Limited to 3 jobs at a time
- **Scan Timeout**: 10 minutes (increased for ARM64 architecture)

## Security Scanners

### Vulnerability Scanner

Scans container images for CVEs using the Trivy vulnerability database.

- **Severities Reported**: CRITICAL, HIGH, MEDIUM
- **Ignore Unfixed**: True (reduces noise from vulnerabilities without patches)
- **Scan Frequency**: On deployment + daily rescans
- **Scan Mode**: ClientServer (built-in Trivy server)

**View vulnerability reports:**

```bash
# List all vulnerability reports
kubectl get vulnerabilityreports -A

# Get detailed report for a specific workload
kubectl get vulnerabilityreport -n <namespace> <report-name> -o yaml

# Filter for CRITICAL vulnerabilities only
kubectl get vulnerabilityreports -A -o json | \
  jq '.items[] | select(.report.summary.criticalCount > 0)'
```

### Configuration Audit Scanner

Scans Kubernetes resources for misconfigurations and security best practices violations.

**Checks include:**

- Missing security contexts
- Privileged containers
- Host network/PID/IPC usage
- Insecure capabilities
- Missing resource limits
- Writable root filesystems

```bash
# List configuration audit reports
kubectl get configauditreports -A

# View specific report
kubectl get configauditreport -n <namespace> <name> -o yaml
```

### RBAC Assessment Scanner

Analyzes ClusterRoles and Roles for overly permissive configurations.

**Identifies:**

- Wildcard permissions (`*` verbs or resources)
- Cluster-admin equivalent permissions
- Dangerous permissions (create pods, exec, proxy)
- Service account token access

```bash
# List RBAC assessment reports
kubectl get rbacassessmentreports -A
kubectl get clusterrbacassessmentreports
```

### Exposed Secrets Scanner

Detects accidentally embedded secrets in container image layers.

**Scans for:**

- AWS credentials
- API keys
- Private keys
- Passwords
- OAuth tokens

```bash
# Check for exposed secrets (CRITICAL findings)
kubectl get exposedsecretreports -A
```

### Compliance Scanner

Generates compliance reports against industry standards.

**Supported frameworks:**

- CIS Kubernetes Benchmark v1.23
- NSA/CISA Kubernetes Hardening Guidance v1.0
- Kubernetes Pod Security Standards (Baseline, Restricted)

```bash
# View compliance reports
kubectl get clustercompliancereport

# Detailed CIS Kubernetes Benchmark results
kubectl get clustercompliancereport k8s-cis-1.23 -o yaml

# NSA Hardening Guidance results
kubectl get clustercompliancereport k8s-nsa-1.0 -o yaml
```

#### Weekly Compliance Summary CronJob

A weekly CronJob (`compliance-reporter`, deployed 2026-03-01) collects compliance data and posts a summary to AlertManager:

- **Schedule:** Monday 8:00 AM UTC
- **Image:** `docker.io/alpine/k8s:1.37.4` (kubectl, jq, curl; runs as UID 65532 with `HOME=/tmp`). It used `bitnami/kubectl:latest` until 2026-12-19: zot never refreshes a cached `:latest` tag, so that image froze with 20 critical CVEs (homelab #1339)
- **Data collected:** All 4 ClusterComplianceReports (pass/fail/total) + vulnerability summary
- **Delivery:** POST to AlertManager API as an informational alert
- **Resources:** 50m/192Mi requests, 200m/384Mi limits
- **RBAC:** Dedicated ServiceAccount with read-only access to compliance and vulnerability CRDs

**Configuration files:**

- `manifests/base/trivy-operator/compliance-report-rbac.yaml` - ServiceAccount, ClusterRole, ClusterRoleBinding
- `manifests/base/trivy-operator/compliance-report-cronjob.yaml` - CronJob definition

## Scanning before deploy (image gate)

Since 2026-11-21 the in-cluster image builds (Argo Workflows `lifeonabike-build`,
`lifeonabike-agent-build`, `flink-demo-build`) scan an image **before** it is tagged for deployment,
using the shared `image-gate` WorkflowTemplate: a trivy 0.76.2 client against this trivy-server
(`trivy-service.trivy-system:4954`), failing on any CRITICAL that has a fixed version. See
[Argo Workflows](./argo-workflows.md#image-gate). trivy-operator remains the runtime check, for CVEs
published after an image shipped. trivy-system admits the build pods over HBONE (15008) and, in its
AuthorizationPolicy, the `argo-workflows/argo-workflow` service account on 4954.

## Monitoring and Alerts

### Grafana Dashboard

Access at: `https://grafana.k8s.n37.ca`

**Dashboard: "Trivy Security Overview"**

:::note Dashboard Updated (2026-02-07)
Dashboard restored to full functionality after the v0.29.0 vulnerability scanning bug was resolved (PR #410). All panels including vulnerability counts, images scanned, and severity breakdowns are now active.
:::

Panels include:

- **Compliance Overview**: CIS Kubernetes Benchmark and NSA Hardening Guidance pass/fail counts
- **RBAC Assessment**: Critical/High severity RBAC issues by ClusterRole and Role
- **Configuration Audit**: Config audit findings by severity and resource type
- **Exposed Secrets**: Detection of secrets in container images
- **Scanner Status**: Health check showing active scanners

**Restored panels** (since PR #410 fix):

- Total vulnerability counts by severity
- Images scanned
- Vulnerabilities by image (sortable table)
- Severity distribution pie chart
- Namespace vulnerability breakdown

### Prometheus Alerts

PrometheusRule: `trivy-operator-alerts`

:::note Alerts Updated (2026-02-07)
All alerts restored to active status after the v0.29.0 vulnerability scanning bug was resolved (PR #410).
:::

All seven rules, as deployed (verified 2026-11-15). `info` routes to
Alertmanager's null receiver, so it is visible in the Alertmanager UI but never
mailed.

| Alert | Severity | Fires when |
|-------|----------|------------|
| `ClusterRoleRBACIssuesIncreased` | warning | ClusterRole Critical or High RBAC findings rose vs. 24h ago (one alert per severity) |
| `CriticalVulnerabilitiesIncreased` | warning | CRITICAL count across **running images, each counted once**, rose vs. 24h ago |
| `ImageCriticalVulnerabilitiesHigh` | warning | A single running image carries >10 CRITICALs, each image counted once (`for: 6h`; localstack 4.14.0 and uptime-kuma 2.5.13 excluded by exact tag) |
| `HighVulnerabilitiesIncreased` | info | HIGH count across running images, each counted once, rose vs. 24h ago |
| `CriticalConfigurationIssues` | warning | Any Role/ClusterRole config audit report has a Critical finding |
| `ExposedSecretsDetected` | critical | Critical/High secret found in an image (localstack excluded) |
| `ClusterComplianceFailuresIncreased` | warning | A compliance framework (CIS, NSA, PSS Baseline/Restricted) has more failing controls than 24h ago, one alert per report `title` |

#### Why the posture alerts became deltas (2026-11-15)

Six rules compared inherent posture against a fixed threshold, so they fired
permanently and never cleared:

| Removed | Expression | Value on 2026-11-15 |
|---------|-----------|---------------------|
| `CriticalClusterRoleRBACIssues` | Critical RBAC findings `> 0` | 48 |
| `HighClusterRoleRBACIssues` | High RBAC findings `> 10` | 23 |
| `HighVulnerabilityCount` | Critical+High CVEs `> 50` | ~1,600 |
| `CISKubernetesBenchmarkFailures` | failing controls `> 0` | 16 |
| `NSAKubernetesHardeningFailures` | failing controls `> 0` | 7 |
| `PSSBaselineComplianceFailures` / `PSSRestrictedComplianceFailures` | failing controls `> 0` | 3 / 3, but see below |

The RBAC findings are mostly KSV041 (can manage secrets) and KSV046 (can manage
all resources) on operator ClusterRoles that genuinely need those grants. The
rules had been demoted to `info` on 2026-09-14 to stop a daily email, which also
meant **nothing** notified on RBAC drift. They now use the same
`x - x offset 24h > 0` pattern as `CriticalVulnerabilitiesIncreased`: silent
while the posture is steady, firing when a chart upgrade or new app makes it
worse, and resolving once the higher count is 24h old. The 14-day maximum of
each new RBAC and compliance delta was 0 when they were introduced.

:::warning The PSS rules could never fire
They matched `title=~".*PSS.*"`, but trivy-operator's report titles are
`Kubernetes Pod Security Standards - Baseline` and `... - Restricted`, which do
not contain "PSS". Both rules, including Restricted at `warning`, matched
nothing from the day they were added (2026-03-01). The replacement groups by
`title` instead of matching it, so there is no regex to get wrong, and a newly
enabled framework is covered without editing the rule. It aggregates with
`max by (title)` because the raw series carry a `pod` label that changes on
every trivy-operator restart, which would break the `offset 24h` match.
:::

`HighVulnerabilitiesIncreased` stays `info` deliberately: the HIGH count rose in
171 of the 336 hours before the change, because it moves with nearly every image
bump.

#### Why `CriticalVulnerabilitiesDetected` was removed

The old rule was `trivy_image_vulnerabilities{severity="Critical"} > 0`, evaluated **per workload**. On this cluster that meant **51 permanently-firing alerts** — over three quarters of everything Alertmanager was showing.

Every one of them was true. That was the problem. They described a standing condition nobody could act on today: upstream images ship with CRITICAL CVEs, most have no fixed version available, and the set barely changes week to week. The alerts carried no information because they never changed state.

The replacement asks two questions that *are* actionable:

```yaml
# 1. Did it get worse? (a new CVE, or a newly-vulnerable image landed)
- alert: CriticalVulnerabilitiesIncreased
  expr: |
    sum(trivy:running_image_vulnerabilities:max{severity="Critical"})
    - sum(trivy:running_image_vulnerabilities:max{severity="Critical"} offset 24h) > 0

# 2. Is any single image an outlier worth prioritising?
- alert: ImageCriticalVulnerabilitiesHigh
  expr: |
    max by (image_repository, image_tag) (
      trivy:running_image_vulnerabilities:max{severity="Critical"}
        unless trivy:running_image_vulnerabilities:max{image_repository="localstack/localstack", image_tag="4.14.0"}
        unless trivy:running_image_vulnerabilities:max{image_repository="louislam/uptime-kuma", image_tag="2.5.13"}
    ) > 10
  for: 6h
```

The standing total is still visible on dashboards — it just no longer alerts per workload. Routine CVE reduction belongs in the [remediation workflow](./trivy-vulnerability-remediation.md), not in the alert stream.

:::note `HighRiskRBACPermissions` deleted as a duplicate
It was an un-aggregated twin of `CriticalClusterRoleRBACIssues` (itself replaced by `ClusterRoleRBACIssuesIncreased` on 2026-11-15) — same underlying condition, counted per ClusterRole instead of summed, so every real finding alerted twice.
:::

#### Each running image counted once (2026-11-21)

`trivy_image_vulnerabilities` has one series per VulnerabilityReport, and there is one report per
ReplicaSet / DaemonSet / Job. Summed raw, it counts an image once per workload that runs it
(argo-events v1.9.11: 7 criticals in 5 reports, summed as 35), and it keeps counting an image after
its pods are gone, until the report's 24h TTL. After the 2026-11-21 Renovate batch that made
`CriticalVulnerabilitiesIncreased` go pending at +6 with no new CVE: uptime-kuma 2.5.12 was counted
next to the stale 2.5.11 report it replaced.

Both `*Increased` alerts now use a recording rule:

```yaml
- record: trivy:running_image_vulnerabilities:max
  expr: |
    max by (image_repository, image_tag, severity) (
      trivy_image_vulnerabilities{severity=~"Critical|High"}
    )
    and on (image_repository, image_tag)
    ( <kube_pod_container_info and kube_pod_init_container_info, with image_repository and
      image_tag parsed out of the `image` label by label_replace> )
```

On that day the raw sum was 102 criticals and the per-running-image count 61. The join is on
repository + tag, **not digest**: trivy records the per-platform manifest digest and the kubelet
usually the multi-arch index digest, so a digest join silently dropped running images (strimzi,
python, busybox). A promtool test replaying the uptime-kuma case: the old rule fired +13, the new
one stays silent, and a genuinely worse image still fires. The rule has no history when first
deployed, so both alerts stay silent for 24h afterwards.

An earlier note here (2026-09-07) concluded stale reports did not inflate the counts; for a
standing total that was fair, but a 24h delta is exactly where they show up.

`ImageCriticalVulnerabilitiesHigh` moved to the same recording rule on 2026-11-28 (homelab #1275).
Summing raw reports had it reporting `bitnami/kubectl:latest` (used by three CronJobs) as 60 criticals
for 20 unique. With each running image counted once, two exemptions were no longer needed and were
removed: argo-events v1.9.11 (7 unique, below the threshold) and argocd v3.5.6 (no longer running).
localstack 4.14.0 stays exempt.

**2026-12-19:** bitnami/kubectl was replaced by `alpine/k8s:1.37.4` (0 criticals) in all four places it ran, which cleared its alert once the last finished Jobs that referenced it were deleted. uptime-kuma 2.5.13 (13 criticals, all in bundled chromium, Node packages and Go 1.20.5; the newest stable release) was accepted and exempted by exact tag, so the next release is evaluated again automatically. An exemption is always pinned to one tag, with a comment saying why.

### Metrics

Trivy Operator exports Prometheus metrics at: `http://trivy-operator.trivy-system.svc:8080/metrics`

**Key metrics:**

- `trivy_image_vulnerabilities{severity="Critical|High|Medium"}`: Vulnerability counts per image
- `trivy_cluster_compliance{title, status}`: Compliance check pass/fail
- `trivy_image_exposedsecrets`: Exposed secret findings

## Vulnerability Remediation

For detailed vulnerability response procedures, see: [Trivy Vulnerability Remediation Guide](./trivy-vulnerability-remediation.md)

**Quick remediation workflow:**

1. **Alert Triage**: Review alert, identify affected workload
2. **Assessment**: Check CVE exploitability and impact
3. **Remediation**: Update image, rebuild, or accept risk with mitigation
4. **Verification**: Rescan and confirm vulnerability resolved

## Resourcing — the operator OOMKills quietly (2026-09-09)

trivy-operator was restarting **29 times in 2 days** (~14/day) and starved on both axes at once:

| Resource | Old limit | Measured | Verdict |
|---|---|---|---|
| memory | 300Mi | `max_over_time([24h])` repeatedly **296–300 MiB** | living *at* the ceiling |
| cpu | 300m | **301m** | pegged, permanently throttled |

The memory figure is the telling one. It wasn't spiking past a sane ceiling — it sat at the ceiling continuously and died whenever a scan pushed it over. Roughly **1% headroom**.

Raised to **512Mi / 500m** (requests **256Mi / 100m** — the old 100Mi request was so far below real usage the scheduler had no idea what this pod costs). Afterwards: **0 restarts**, settled at ~259 MiB, having been observed briefly at **303–305 MiB** — above the old limit, which is what proves the limit was the cause rather than a symptom.

:::caution Scan data is unreliable while the operator is OOMKilling
CVE counts during an OOM loop reflect whatever scans happened to complete, not the cluster. After fixing this, `CriticalVulnerabilitiesIncreased` fired on a genuine 179 → 190 rise — confirmed real because **scan coverage was identical (77 images) on both sides** of the comparison. Always check coverage before treating a CVE delta as new exposure.
:::

## Operational Notes

### First 24 Hours (2026-01-05 to 2026-01-06)

**Deployment Success:**

- Initial deployment via ArgoCD completed successfully
- All CRDs installed without issues
- Trivy vulnerability database downloaded (ARM64 compatible)
- ServiceMonitor discovered by Prometheus
- Grafana dashboard loaded and displaying metrics

**Scanning Performance:**

- Initial cluster scan: ~2 hours to complete all 77 images
- Average scan job duration: 3-5 minutes per image
- No scan timeouts encountered (10-minute limit configured)
- Resource usage within limits (no OOM kills, CPU throttling minimal)

**Metrics Observations:**

- Vulnerability counts decreased slightly overnight (53→43 CRITICAL, 754→606 HIGH)
- Vulnerability reduction attributed to images being rescanned with the updated vulnerability database
- 77 vulnerability reports active (covering all workloads across cluster)
- Scan jobs run on-demand for new deployments and every 24h for existing images

**Alert Behavior:**

- Vulnerability alerting reworked 2026-09-07 — `CriticalVulnerabilitiesDetected` replaced by delta + outlier rules (see [Monitoring and Alerts](#monitoring-and-alerts))
- HighVulnerabilityCount alert firing for images with >20 HIGH CVEs
- No false positives detected in first 24 hours
- Email notifications confirmed working via AlertManager

**Recommendations from First Day:**

1. Priority remediation targets identified: Promtail, Synology CSI, ArgoCD Redis
2. No immediate critical exposures (no exposed secrets, no internet-facing critical CVEs)
3. Consider scheduling remediation work during next maintenance window
4. Monitor resource usage trends over next week

## Current Security Posture

**Latest Scan Results** (2026-01-12):

| Metric | Count | Change from Initial (2026-01-05) |
|--------|-------|----------------------------------|
| Total Images Scanned | 95 | +18 images |
| CRITICAL Vulnerabilities | 10 | **-81%** (43 → 10) |
| HIGH Vulnerabilities | 332 | **-56%** (754 → 332) |
| MEDIUM Vulnerabilities | 1,074 | **-28%** (1,499 → 1,074) |

**Vulnerability Trend:** ⬇️ **EXCELLENT** (Major remediation effort 2026-01-07 through 2026-01-11)

**Remaining CRITICAL vulnerabilities (10 total):**

| Component | CRITICAL | Blocker |
|-----------|----------|---------|
| Synology CSI (3 images) | 9 | Awaiting upstream v1.2.2 |
| Trivy Server | 1 | Awaiting Alpine base image fix |

**Recently remediated:**

- ✅ Promtail: 7 → 0 CRITICAL (2026-01-07)
- ✅ ArgoCD Redis: 3 → 0 CRITICAL (2026-01-11)
- ✅ MetalLB FRR: 8 → 0 CRITICAL (2026-01-11)
- ✅ Blackbox/SNMP Exporters: 4 → 0 CRITICAL (2026-01-11)

**Note:** Remaining vulnerabilities blocked on upstream vendor releases.

## Configuration Files

| File | Purpose |
|------|---------|
| `manifests/applications/trivy-operator.yaml` | ArgoCD Application definition |
| `manifests/base/trivy-operator/values.yaml` | Helm values (scanners, resource limits) |
| `manifests/base/trivy-operator/namespace.yaml` | trivy-system namespace |
| `manifests/base/trivy-operator/trivy-alerts.yaml` | PrometheusRule for vulnerability alerts |
| `manifests/base/trivy-operator/compliance-report-rbac.yaml` | RBAC for compliance CronJob |
| `manifests/base/trivy-operator/compliance-report-cronjob.yaml` | Weekly compliance summary CronJob |
| `manifests/base/grafana/dashboards/trivy-security-dashboard.yaml` | Grafana dashboard JSON |

## Maintenance

### Update Trivy Operator

```bash
# Check for new Helm chart versions
helm search repo aquasecurity/trivy-operator --versions

# Update ArgoCD Application
vim manifests/applications/trivy-operator.yaml
# Update targetRevision

# Commit and deploy
git commit -am "chore: Update Trivy Operator to vX.Y.Z"
git push
```

### Update Vulnerability Database

Trivy automatically updates the vulnerability database daily. To force an update:

```bash
# Restart Trivy server to trigger database update
kubectl rollout restart statefulset/trivy-server -n trivy-system
```

### Adjust Scan Configuration

Edit `manifests/base/trivy-operator/values.yaml`:

```yaml
operator:
  # Increase concurrent scans (default: 3)
  scanJobsConcurrentLimit: 5

  # Adjust scan timeout
  scanJobTimeout: 15m

trivy:
  # Change severity filter
  severity: "CRITICAL,HIGH"  # Remove MEDIUM

  # Include unfixed vulnerabilities
  ignoreUnfixed: false
```

## Troubleshooting

### Scan Jobs Failing

```bash
# Check scan job logs
kubectl get pods -n trivy-system -l app=trivy-operator

# View logs from failed scan
kubectl logs -n trivy-system <scan-job-pod>

# Common issues:
# - Timeout: Increase scanJobTimeout
# - Memory: Increase scan job memory limits
# - Network: Check Trivy server connectivity
```

### High Resource Usage

```bash
# Check current resource consumption
kubectl top pods -n trivy-system

# Reduce concurrent scans
# Edit values.yaml: scanJobsConcurrentLimit: 2

# Increase scan report TTL to reduce rescans
# Edit values.yaml: scannerReportTTL: "48h"
```

### Missing Reports

```bash
# Verify Trivy Operator is running
kubectl get pods -n trivy-system

# Check operator logs
kubectl logs -n trivy-system deployment/trivy-operator

# Manually trigger scan by deleting report
kubectl delete vulnerabilityreport -n <namespace> <report>
```

### ServiceMonitor Not Discovered by Prometheus

**Symptom:** Grafana Trivy dashboard shows no data, but Trivy metrics endpoint is accessible.

**Cause:** Trivy Helm chart uses `serviceMonitor.labels` (not `serviceMonitor.additionalLabels`).

**Solution:**

```yaml
# In values.yaml - CORRECT
serviceMonitor:
  enabled: true
  labels:  # NOT additionalLabels
    release: kube-prometheus-stack
  interval: "60s"
```

**Manual fix:**

```bash
kubectl label servicemonitor -n trivy-system trivy-operator release=kube-prometheus-stack
```

### ARM64 Image Registry Issues

**Symptom:** Trivy pods fail to start with image pull errors.

**Cause:** ghcr.io doesn't have ARM64 Trivy images.

**Solution:** Use `mirror.gcr.io` for ARM64 compatibility:

```yaml
# In values.yaml
trivy:
  image:
    registry: mirror.gcr.io
    repository: aquasecurity/trivy
```

### Metrics Cardinality Too High

**Symptom:** Prometheus memory usage spiking, slow queries on Trivy metrics.

**Cause:** Per-CVE metrics enabled (creates thousands of unique metric series).

**Solution:** Disable high-cardinality metrics:

```yaml
# In values.yaml
operator:
  metricsFindingsEnabled: true      # Keep aggregate counts
  metricsVulnIdEnabled: false       # Disable per-CVE ID (high cardinality)
  metricsExposedSecretInfo: false   # Disable secret details
  metricsConfigAuditInfo: false     # Disable detailed audit info
```

## Security Considerations

- **PVC Encryption**: Vulnerability database stored on Synology NAS (encrypted at rest)
- **RBAC**: Trivy Operator has cluster-wide read permissions to scan all resources
- **Network Access**: Trivy server needs internet access to download vulnerability database
- **Secret Scanning**: Only scans image layers, does not access Kubernetes Secrets

## Resources

- **Official Documentation**: [aquasecurity.github.io/trivy-operator/](https://aquasecurity.github.io/trivy-operator/)
- **Helm Chart**: [github.com/aquasecurity/trivy-operator/tree/main/deploy/helm](https://github.com/aquasecurity/trivy-operator/tree/main/deploy/helm)
- **Trivy Documentation**: [aquasecurity.github.io/trivy/](https://aquasecurity.github.io/trivy/)
- **CRD Reference**: [aquasecurity.github.io/trivy-operator/latest/docs/crds/](https://aquasecurity.github.io/trivy-operator/latest/docs/crds/)

---

**Last Updated:** 2026-12-19
