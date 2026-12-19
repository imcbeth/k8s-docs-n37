---
title: "Velero"
description: "Kubernetes backup and disaster recovery solution"
---

# Velero

Velero provides backup and disaster recovery capabilities for the Raspberry Pi 5 Kubernetes homelab cluster, protecting critical persistent volumes and cluster resources.

## Overview

- **Namespace:** `velero`
- **Helm Chart:** `vmware-tanzu/velero`
- **Chart Version:** `12.2.6` (as of 2026-12-19, verified against the cluster; running image `velero/velero:v1.18.5`)
- **App Version:** `v1.18.5`
- **Velero 1.19 on hold** (since 2026-11-29; Renovate is capped below it): the 1.19 upgrade applies new CRDs first, chart 12.2.6 still ships 1.18's and we run `upgradeCRDs: false`; 1.19 also pairs with velero-plugin-for-aws v1.15, while we are pinned to v1.13.2 because v1.14+ sends `x-amz-tagging`, which Backblaze B2 rejects. Waits for a chart release with 1.19 and a plugin tested against B2.
- **Deployment:** Managed by ArgoCD
- **Backup Storage:** Backblaze B2 (production)
- **Backup Strategy:** Daily PVC backups + Weekly cluster resource backups

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│ Velero Server (1 pod)                                   │
│ - 100m/200m CPU, 128Mi/256Mi RAM (request/limit)        │
│ - Manages backup/restore operations                     │
│ - CSI snapshot coordination                            │
└─────────────────────────────────────────────────────────┘
                          ↓
        ┌─────────────────┴──────────────────┐
        ↓                                    ↓
┌──────────────────────────────────┐  ┌──────────────────────┐
│ CSI Snapshots (Primary Method)  │  │ S3 Storage           │
│ - snapshot-controller v8.6.0    │  │ - Backblaze B2 (prod)│
│ - Synology CSI driver            │  │ - 11 nines durability│
│ - Storage-native snapshots       │  │ - Backup metadata    │
│ - Fast backup/restore            │  │ - Offsite DR         │
└──────────────────────────────────┘  └──────────────────────┘
                ↓
┌──────────────────────────────────┐
│ Synology NAS Storage             │
│ - iSCSI LUN snapshots            │
│ - Hardware-accelerated           │
│ - Instant snapshot creation      │
└──────────────────────────────────┘
```

**Components:**

- **Velero Server**: Manages backup/restore operations, schedules, creates VolumeSnapshot resources
- **snapshot-controller v8.6.0** (CRDs from external-snapshotter v8.7.1): Kubernetes controller that processes VolumeSnapshot requests
- **Synology CSI Driver**: Creates storage-native snapshots on Synology NAS
- **S3 Storage**: Object storage for backup metadata (LocalStack for testing, Backblaze B2 for production)

**Note:** Kopia file-level backups were disabled (2026-01-05) in favor of CSI snapshots, which are more efficient for block storage.

## Backup Strategy

### Backup Schedule Overview

| Schedule | Time | Retention | Scope | Method |
|----------|------|-----------|-------|--------|
| `velero-daily-argocd` | 1:30 AM | 30 days | argocd namespace | Resources only |
| `velero-daily-critical-pvcs` | 2:00 AM | 30 days | default, loki, trivy-system, uptime-kuma, zot | CSI snapshots |
| `velero-weekly-cluster-resources` | 3:00 AM Sunday | 90 days | All namespaces | Resources only |

### Daily ArgoCD Configuration Backup (1:30 AM)

- **Schedule**: Every day at 1:30 AM
- **Retention**: 30 days
- **Namespaces**: argocd only
- **Method**: Kubernetes resources (Applications, AppProjects, ConfigMaps, Secrets)
- **Data**: ~50 resources (stateless, no PVCs)
- **Purpose**: Daily recovery point for ArgoCD configuration changes

### Daily Critical PVC Backup (2:00 AM)

- **Schedule**: Every day at 2:00 AM
- **Retention**: 30 days
- **Namespaces**: default (Prometheus, Grafana), loki
- **Method**: CSI snapshots only (storage-native snapshots on Synology NAS)
- **Total Data**: ~75Gi (Prometheus 50Gi, Loki 20Gi, Grafana 5Gi)
- **Backup Duration**: ~20 seconds (instant snapshot creation)

### Weekly Cluster Resource Backup (3:00 AM Sunday)

- **Schedule**: Every Sunday at 3:00 AM
- **Retention**: 90 days
- **Scope**: All cluster resources (ArgoCD apps, ConfigMaps, Secrets, etc.)
- **Method**: Kubernetes resource backup only (no PVCs)

## Cluster PVCs

All persistent volumes in the cluster. The daily critical PVC backup schedule covers `default`, `loki`, `trivy-system`, `uptime-kuma` and `zot`. See [backup coverage](#backup-coverage-is-not-backup-success-2026-09-07) for what is deliberately excluded and why.

| Component | Namespace | Size | Storage Class | Data Type | Backed Up |
|-----------|-----------|------|---------------|-----------|-----------|
| **Prometheus** | default | 50Gi | synology-iscsi-retain | Metrics TSDB (10-day retention) | Yes (daily) |
| **Loki** | loki | 20Gi | synology-iscsi-retain | Log chunks/TSDB (7-day retention) | Yes (daily) |
| **Grafana** | default | 5Gi | synology-iscsi-retain | Dashboards, datasources, plugins | Yes (daily) |
| **Trivy Server** | trivy-system | 5Gi | synology-iscsi-retain | Vulnerability database | Yes (daily) |
| **Uptime Kuma** | uptime-kuma | 5Gi | synology-iscsi-delete | Monitors + heartbeat history | Yes (daily, since #907) |
| **Zot** | zot | 50Gi | synology-iscsi-retain | OCI registry (cache + local pushes) | Yes (daily, since #910) |
| **Tempo** | tempo | 10Gi | synology-iscsi-retain | Traces (short TTL) | No — regenerable |
| **LocalStack** | localstack | 2Gi | synology-iscsi-delete | Test S3 emulator | No — disposable |

**Falco Redis had a 1Gi PVC and no longer does.** Its Redis runs with `save ""` and AOF off, so the volume could never hold anything — verified empty on both the live volume and a restore of it. Removed 2026-09-09, and `falco` dropped from the backup schedule along with it.

## Incident: 16 days of silent backup failure (2026-07-31)

Every Velero backup failed for ~16 days without anyone noticing. Two independent faults had to line up, and both are worth guarding against.

### Fault 1 — a version pin that did not pin

`velero-plugin-for-aws` **v1.14.x sends an `x-amz-tagging` header on every PutObject**. Backblaze B2 rejects it:

```
rpc error: ... PutObject, https response error StatusCode: 400,
api error InvalidArgument: Unsupported header 'x-amz-tagging' received for this API call.
```

The plugin had been pinned to **v1.13.2** (which predates object tagging) with a comment in `values.yaml`. On 2026-07-16 Renovate bumped it to v1.14.2 **straight past that comment** — a comment is not a pin. Every backup went to `Failed` from that day.

:::danger A pin comment does nothing
`# PINNED — do not bump` in a values file has no effect on Renovate. Anything pinned for a compatibility reason must be in `renovate.json` `ignoreDeps` (or carry an `allowedVersions` constraint).

Watch the dep name too: `ignoreDeps: ["synology-csi"]` silently never matched, because Renovate's depName for that image is `synology/synology-csi`. A wrong-named entry is as ineffective as no entry, with no warning. Match the name exactly as it appears in the PR title.
:::

### Fault 2 — the alert that would have caught it had never loaded

`VeleroBackupFailed` and `VeleroBackupDelayed` existed and looked correct. They had **never fired in 198 days** — the `velero-alerts` PrometheusRule sat in the `velero` namespace without the `release: kube-prometheus-stack` label that Prometheus's `ruleSelector` requires, so Prometheus never loaded it. `kubectl get prometheusrule` listed it happily; `/api/v1/rules` showed zero velero rules.

:::warning A PrometheusRule existing is not a PrometheusRule loading
Always confirm a new or moved rule actually reached Prometheus:

```bash
kubectl -n default exec prometheus-kube-prometheus-stack-prometheus-0 -c prometheus -- \
  wget -qO- localhost:9090/api/v1/rules | grep -c '<YourAlertName>'
```

A rule in the wrong namespace or missing the `release` label is invisible — and silently so.
:::

### Detecting this class of failure

`velero_backup_last_successful_timestamp` is the single most useful signal — it is a per-schedule gauge that keeps ticking up when backups stop:

```promql
# Hours since the last successful backup, per schedule
(time() - velero_backup_last_successful_timestamp) / 3600
```

During the incident this read ~382h while ArgoCD still showed the velero app `Synced + Healthy` — app health says nothing about whether backups succeed.

## Restored PVCs inherit the source's reclaim policy

:::warning A restore-then-delete cycle strands the LUN
Found 2026-09-10, in the restore validator's own debris. A PVC created by a Velero restore inherits the **source** volume's `persistentVolumeReclaimPolicy`. Most volumes here use `synology-iscsi-`**`retain`**, so deleting the restored PVC leaves the PV in `Released` state — and its NAS LUN allocated.

Three orphans had accumulated, 24Gi total, including a 20Gi loki volume stranded since February. Cleaning up the PVC is not enough.
:::

### Reclaiming an orphan needs `patch`, not `delete`

Flip the reclaim policy and the PV controller does the rest, LUN included:

```bash
kubectl patch pv <pv> -p '{"spec":{"persistentVolumeReclaimPolicy":"Delete"}}'
```

Verified: an orphaned PV disappeared **20 seconds** after the patch, with no `delete` call at all.

That distinction matters for automation. `persistentvolumes` is cluster-scoped, so anything reclaiming them needs a ClusterRole — and `get/list/patch` is enough. Granting cluster-wide `delete` on PVs would let a bug in a cleanup script destroy production volumes; `patch` cannot.

### Finding them

```bash
kubectl get pv -o json | jq -r '.items[] | select(.status.phase=="Released")
  | "\(.metadata.name)  \(.spec.capacity.storage)  was: \(.spec.claimRef.namespace)/\(.spec.claimRef.name)"'
```

The `cluster-healthcheck` CronWorkflow checks this daily and reports `pvs: released=...`.

## Backup coverage is not backup success (2026-09-07)

Every Velero alert on this cluster answered one question: *did the backups we configured run?* None answered the other one: *are they pointed at everything that matters?*

`uptime-kuma` held a **5Gi iSCSI PVC, 135 days old, containing 14 monitors and 1.95M heartbeats, that had never been backed up once.** Not a Velero fault — the namespace was simply never added to `velero-daily-critical-pvcs`. Its StorageClass is `synology-iscsi-**delete**`, so there was no reclaim-policy safety net either. Every nightly backup reported `Completed`, with zero errors, the entire time.

It surfaced only because a one-way Uptime Kuma migration needed a rollback and there wasn't one.

### Current coverage

`velero-daily-critical-pvcs` (`0 2 * * *`, CSI snapshots, 30-day TTL):

| Namespace | Holds |
|---|---|
| `default` | Prometheus, Grafana |
| `loki` | Loki |
| `trivy-system` | Trivy vulnerability DB |
| `uptime-kuma` | Monitors + heartbeat history — **added 2026-09-07 (#907)** |
| `zot` | OCI registry — **added 2026-09-08 (#910)** |
| `lifeonabike` | lifeonabike-agent state (`lifeonabike-agent-data`). **Not** the 100Gi photo inbox: it is a static NFS volume from the NAS, which CSI cannot snapshot (`defaultVolumesToFsBackup: false`); it is only as safe as the NAS share itself. The 2026-11-21 02:00 backup took 7/7 CSI snapshots |

`falco` was removed on 2026-09-09: its Redis no longer has a PVC. A separate schedule,
`velero-daily-argocd` (`30 1 * * *`), backs up the `argocd` namespace's resources, and
`velero-weekly-cluster-resources` (`0 3 * * 0`, 90-day TTL) takes every namespace's resources
without volumes. Verified against the cluster 2026-11-21.

Deliberately unprotected, and recorded as such so the alert stays quiet:

| Namespace | Why |
|---|---|
| `localstack` | test S3 emulator, disposable |
| `tempo` | 5.8M of short-TTL traces, regenerable |
| `argo-events` | the EventBus's JetStream store, transient by design (72h maxage); sensors re-create their K/V buckets on restart (added 2026-11-15) |

`zot` was the debatable one — 50Gi, mostly pull-through cache that repopulates from upstream. It is backed up anyway because it is **also the local push target**: images built and pushed to `registry.k8s.n37.ca` may exist nowhere else, and separating those from cached layers after a loss is not practical. CSI snapshots are copy-on-write, so the nightly cost is the delta rather than 50Gi.

### The alert that closes the gap

`PVCNotCoveredByBackup` fires on any PVC in a namespace no schedule covers:

```yaml
expr: |
  kube_persistentvolumeclaim_info{
    namespace!~"default|loki|trivy-system|uptime-kuma|localstack|tempo|zot|lifeonabike|argo-events"
  }
for: 6h   # short-lived PVCs from restore tests and CI must not fire
```

Adding a namespace to the schedule means adding it to this exclusion too. That coupling is deliberate: it forces an explicit decision about whether a new stateful workload is worth protecting, instead of defaulting to silence.

### Lingering VolumeSnapshots mean failure, not success

Worth knowing before drawing conclusions from `kubectl get volumesnapshot -A`: after a **successful** backup, Velero deletes the `VolumeSnapshot` and `VolumeSnapshotContent` objects, having recorded the snapshot handle in the backup. Their absence is normal.

Snapshots that **linger** are orphans from backups that failed before finalize. On 2026-09-07 this cluster had 81 of them, and the dates gave it away: 07-17 → 07-31 at 5/day is exactly the 16-day B2 outage window. They were evidence of the *old* failure, not of a current one.

Check `status.csiVolumeSnapshotsCompleted` on the backup, and prove restorability with a real restore — not by counting CRs.

## Automated restore validation

`velero-restore-validator` (CronJob, `velero` namespace, 1st of each month at 04:00
America/Edmonton) is what separates **"backups completed"** from **"restores work"**. Each run:

1. Picks the newest `Completed` backup from the `velero-daily-critical-pvcs` schedule.
2. Restores one real namespace into the `velero-restore-test` scratch namespace.
3. Waits for the restored PVC to reach `Bound`.
4. Starts a verify pod that mounts the volume, finds a non-empty file, and **reads bytes off
   it** with `dd` — existence alone is not proof; an empty volume mounts perfectly well.
5. Deletes the verify pod, PVCs and Restore, reclaiming the PVs.

The target rotates by month index over `uptime-kuma → trivy-system → loki`, so a different
workload's data is exercised each month.

:::info Two validators exist and they test different things
`velero-backup-validation` (CronWorkflow, argo-workflows) is **synthetic** — it creates its
own namespace and marker ConfigMap, backs that up, restores it, and checks the marker. It
never touches a PVC and never reads real data. It is why 135 days of an unprotected volume
went unnoticed. `velero-restore-validator` is the one that restores real data.
:::

## Restore validation is not validated until it fails (2026-10-01)

The validator's **first unattended run failed**, and the failure was in the validator, not
the backup. It produced three alerts from one cause: `VeleroRestoreValidationFailed`
(critical), `KubeJobFailed`, and `ArgoCDAppDegraded` on velero.

```text
restore phase: Completed
PVC bound: data-trivy-server-0
VERIFY FAIL: volume mounted cleanly but holds no non-empty file.
```

**The restore worked.** 1.4 GiB was present — confirmed with
`kubelet_volume_stats_used_bytes{namespace="trivy-system"}` — behind a `0770` directory owned
by `nobody`.

### Why the verify pod could not read it

The verify pod runs `runAsUser: 0` with `capabilities.drop: ["ALL"]`. That drop removes
**`CAP_DAC_OVERRIDE` and `CAP_DAC_READ_SEARCH`**, which are precisely the capabilities that
let root ignore file modes.

:::danger uid 0 with no capabilities is not privileged
It is an ordinary unprivileged user that happens to be numbered 0. `find /data -type f` could
not traverse a directory whose mode excluded "other", so it returned nothing and the check
reported an empty volume. The comment above that `securityContext` claimed the opposite — that
dropping all capabilities made the check measure data rather than file modes. It measured
exactly the file modes.
:::

### It had only ever passed on the one target it could

The 2026-09-08 proving run validated **uptime-kuma**, which stores world-readable files
(`-rw-r--r-- root root`) at the mount root. The rotation is
`uptime-kuma → trivy-system → loki`, so **month 2 was always going to fail**.

**A validator that passes once, on the only input it is capable of passing on, is not
validated.** Exercise every rotation target before trusting a rotating check — the three
targets here have three different ownership regimes.

### A capability is not the fix — PodSecurity rejects it

Adding `DAC_READ_SEARCH` was tried and rejected at admission:

```text
pods "restore-verify" is forbidden: violates PodSecurity "baseline:latest":
non-default capabilities (container "verify" must not include "DAC_READ_SEARCH"
in securityContext.capabilities.add)
```

The scratch namespace enforces **PodSecurity baseline**, which forbids non-default
capabilities.

:::warning Test in the namespace the workload actually runs in
That capability was first proven in `default`, where baseline is **not** enforced. The test
validated the mechanism and not the deployment. A security-context change proven in a
permissive namespace tells you nothing about a restricted one.
:::

### The fix: fsGroup, not a capability

```yaml
securityContext:
  runAsUser: 0
  fsGroup: 65534
  fsGroupChangePolicy: Always
```

PSA-baseline safe, needs no capability, and **more general than the capability would have
been**. `Always` re-groups the whole restored volume, which matters because the rotation
targets differ:

| Target | Volume ownership |
|---|---|
| `trivy-system` | `fsGroup: 65534` |
| `loki` | `fsGroup: 10001` |
| `uptime-kuma` | root, world-readable |

A fixed `fsGroup` alone would have fixed trivy-system and still failed on loki. Mutating the
restored copy is harmless — it is deleted at the end of every run.

### Verifying a run actually proved something

A `Succeeded` job is not enough; read the log for the `dd` output, which is the only evidence
bytes were read off the volume:

```bash
kubectl -n velero create job --from=cronjob/velero-restore-validator rv-manual
kubectl -n velero logs job/rv-manual
```

```text
reading: /data/trivy/fanal/fanal.db
262144 bytes (256.0KB) copied, 0.191843 seconds, 1.3MB/s
VERIFY OK: restored volume is readable (/data/trivy/fanal/fanal.db)
PASS — backup ... restored from trivy-system and its data is readable
```

Then confirm it cleaned up after itself — the scratch namespace empty and no `Released` PVs:

```bash
kubectl -n velero-restore-test get all,pvc
kubectl get pv | grep -E 'velero-restore-test|Released'
```

:::warning Editing the script: the pod manifest is in an unquoted heredoc
The verify pod is applied via `cat <<EOP | kubectl apply -f -`, unquoted so `$SCRATCH_NS` and
`$VERIFY_IMAGE` interpolate. **Backticks anywhere inside that heredoc — including in comments
— are command-substituted by the shell**, which produced
`/scripts/validate.sh: line 173: drwxrws---: not found`. The script also lives in a ConfigMap
`data:` key, so `yamllint` will not parse it; see
[Pre-commit & CI](../development/pre-commit-ci.md).
:::

## Storage Backends

### Backblaze B2 (Production - Active)

**Current Configuration (as of 2026-01-15):**

```yaml
configuration:
  backupStorageLocation:
    - name: default
      provider: aws
      bucket: velero-backups-homelab-n37
      config:
        region: us-west-004
        s3Url: https://s3.us-west-004.backblazeb2.com

credentials:
  useSecret: true
  existingSecret: "velero-b2-credentials"  # SealedSecret
```

**Features:**

- ✅ 11 nines (99.999999999%) data durability
- ✅ Offsite disaster recovery
- ✅ S3-compatible API
- ✅ Credentials managed via SealedSecret (GitOps-compatible)

**Cost Estimate:**

- Storage: $0.006/GB/month ($6/TB)
- ~100Gi stored ≈ $0.60/month
- Egress: $0.01/GB (first 1GB/day free)
- Total: ~$2-6/month for homelab

### LocalStack (Testing - Available)

LocalStack remains deployed for local testing purposes:

```yaml
config:
  region: us-east-1
  s3ForcePathStyle: "true"
  s3Url: http://localstack.localstack:4566
  insecureSkipTLSVerify: "true"

credentials:
  aws_access_key_id: test
  aws_secret_access_key: test
```

**Use Case:** Testing backup/restore procedures locally
**Limitations:**

- ⚠️ Ephemeral storage - backups lost on pod restart
- ❌ NOT suitable for production disaster recovery

## Deployment via ArgoCD

The Velero deployment is managed through GitOps with ArgoCD using a multi-source configuration:

**Application Manifest:** `manifests/applications/velero.yaml`

```yaml
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: velero
  namespace: argocd
  annotations:
    argocd.argoproj.io/sync-wave: "-5"
spec:
  project: infrastructure
  sources:
    # Source 1: Helm chart from VMware Tanzu
    - repoURL: https://vmware-tanzu.github.io/helm-charts
      chart: velero
      targetRevision: 12.0.1
      helm:
        releaseName: velero
        valueFiles:
          - $values/manifests/base/velero/values.yaml
    # Source 2: Values file reference
    - repoURL: git@github.com:imcbeth/homelab.git
      path: manifests/base/velero
      targetRevision: HEAD
      ref: values
    # Source 3: Additional resources (SealedSecrets for B2 credentials)
    - repoURL: git@github.com:imcbeth/homelab.git
      path: manifests/base/velero
      targetRevision: HEAD
  destination:
    server: https://kubernetes.default.svc
    namespace: velero
  syncPolicy:
    automated:
      prune: true
      selfHeal: true
    syncOptions:
      - CreateNamespace=true
      - ServerSideApply=true
```

**Note:** The third source deploys the kustomization resources including the SealedSecret for B2 credentials.

:::warning velero-plugin-for-aws pinned to v1.13.2
The AWS plugin is pinned to `v1.13.2` in `manifests/base/velero/values.yaml`. Do **not** upgrade to v1.14.x — that version sends an `x-amz-tagging` header that Backblaze B2 rejects, causing all backup uploads to fail with a 400 error. This pin must be maintained manually until B2 adds support for the tagging header (PR #681).

```yaml
initContainers:
  - name: velero-plugin-for-aws
    image: velero/velero-plugin-for-aws:v1.13.2
```

:::

## Resource Allocation

### Velero Server

```yaml
resources:
  requests:
    cpu: 100m
    memory: 256Mi
  limits:
    cpu: 200m
    memory: 512Mi
```

**Total Cluster Overhead:**

- CPU: 100m (~0.5% of 20 cores)
- Memory: 256Mi (~0.3% of 80GB)

**Note:** With CSI snapshots, no node-agent DaemonSet is required, significantly reducing resource overhead compared to Kopia file-level backups.

## Manual Backup Commands

### Create Backups

```bash
# Backup specific namespace with CSI snapshots
velero backup create grafana-manual \
  --include-namespaces default \
  --selector app.kubernetes.io/name=grafana \
  --snapshot-volumes=true

# Backup entire cluster with resources
velero backup create cluster-backup-$(date +%Y%m%d) \
  --include-cluster-resources=true \
  --snapshot-volumes=true

# Backup namespaces with PVCs (CSI snapshots)
velero backup create critical-pvcs-manual \
  --include-namespaces default,loki \
  --snapshot-volumes=true \
  --wait

# Check backup status
velero backup describe critical-pvcs-manual
```

**CSI Snapshot Configuration:**

- `--snapshot-volumes=true`: Use CSI snapshots for PVCs
- `--default-volumes-to-fs-backup=false`: Disable Kopia file-level backups (default in current config)
- VolumeSnapshots are created automatically for PVCs with CSI storage class

### View Backups

```bash
# List all backups
velero backup get

# Describe specific backup
velero backup describe daily-critical-pvcs-20251227020000

# View backup logs
velero backup logs daily-critical-pvcs-20251227020000

# Check backup in S3 (LocalStack)
kubectl -n localstack exec deployment/localstack -- \
  awslocal s3 ls s3://velero-backups/backups/
```

## Restore Commands

### Finding Available Backups from B2

All backups are stored in Backblaze B2 and can be queried using the Velero CLI:

```bash
# List all backups (shows status, age, storage location)
velero backup get

# Filter by schedule name
velero backup get --selector velero.io/schedule-name=velero-daily-critical-pvcs

# Get backup details including CSI snapshot info
velero backup describe <backup-name> --details

# Check backup logs for specific PVC snapshots
velero backup logs <backup-name> | grep -i "volumesnapshot\|storage-loki\|grafana"

# Verify backup phase and items
velero backup describe <backup-name> | grep -E "Phase|Items backed up"
```

**Backup naming convention:** `<schedule-name>-<YYYYMMDDHHMMSS>`

- Example: `velero-daily-critical-pvcs-20260124020024` (Jan 24, 2026 at 02:00:24 UTC)

### Restore from Backup

```bash
# List available backups
velero backup get

# Restore from latest scheduled backup
velero restore create --from-backup daily-critical-pvcs-latest

# Restore specific namespace
velero restore create grafana-restore \
  --from-backup grafana-manual \
  --include-namespaces default

# Check restore status
velero restore describe grafana-restore
velero restore logs grafana-restore
```

### Disaster Recovery Scenarios

**Scenario 1: Single PVC Loss (Grafana)**

```bash
# 1. Scale down deployment
kubectl -n default scale deployment kube-prometheus-stack-grafana --replicas=0

# 2. Delete PVC
kubectl -n default delete pvc kube-prometheus-stack-grafana

# 3. Find latest backup
LATEST_BACKUP=$(velero backup get | awk '/^daily-critical-pvcs-/ {print $1}' | sort | tail -n 1)

# 4. Restore from backup
velero restore create grafana-pvc-restore \
  --from-backup "$LATEST_BACKUP" \
  --include-namespaces default \
  --include-resources pvc,pv

# 5. Scale up deployment
kubectl -n default scale deployment kube-prometheus-stack-grafana --replicas=1

# Time to recovery: < 15 minutes
```

**Scenario 2: StatefulSet PVC Restore (Loki Example)**

Use this procedure when a StatefulSet PVC is lost or corrupted (e.g., Loki logs missing).

```bash
# 1. List available backups and find the one with your data
velero backup get --selector velero.io/schedule-name=velero-daily-critical-pvcs

# 2. Verify the backup contains your PVC (check for CSI snapshot)
velero backup logs velero-daily-critical-pvcs-20260124020024 | grep -i "storage-loki"
# Look for: "Created VolumeSnapshot loki/velero-storage-loki-0-xxxxx"

# 3. Disable ArgoCD auto-sync to prevent reconciliation during restore
kubectl patch application loki -n argocd \
  --type=merge -p '{"spec":{"syncPolicy":{"automated":null}}}'

# 4. Scale down the StatefulSet
kubectl scale statefulset -n loki loki --replicas=0

# 5. Wait for pod termination
kubectl get pods -n loki -l app.kubernetes.io/name=loki,app.kubernetes.io/component=single-binary -w

# 6. Delete the existing PVC (if it exists)
kubectl delete pvc -n loki storage-loki-0

# 7. Restore PVC from backup (CSI snapshot)
velero restore create loki-restore-$(date +%Y%m%d%H%M) \
  --from-backup velero-daily-critical-pvcs-20260124020024 \
  --include-namespaces loki \
  --include-resources persistentvolumeclaims,volumesnapshots.snapshot.storage.k8s.io,volumesnapshotcontents.snapshot.storage.k8s.io \
  --restore-volumes=true

# 8. Monitor restore progress
velero restore describe loki-restore-202601251301

# 9. Verify PVC was restored
kubectl get pvc -n loki

# 10. Scale StatefulSet back up
kubectl scale statefulset -n loki loki --replicas=1

# 11. Wait for pod to be ready
kubectl get pods -n loki -l app.kubernetes.io/name=loki -w

# 12. Re-enable ArgoCD auto-sync
kubectl patch application loki -n argocd \
  --type=merge -p '{"spec":{"syncPolicy":{"automated":{"prune":true,"selfHeal":true}}}}'

# 13. Verify data is accessible
kubectl run curl-test --image=curlimages/curl --rm -it --restart=Never -- \
  curl -s 'http://loki.loki.svc.cluster.local:3100/loki/api/v1/labels'

# Time to recovery: ~5-10 minutes
```

**Important Notes:**

- CSI snapshots are point-in-time; data between backup time and restore will be lost
- Always disable ArgoCD auto-sync first to prevent race conditions
- The restore creates a new PV from the CSI snapshot on Synology NAS
- Verify the backup contains a VolumeSnapshot before attempting restore

**Scenario 3: Full Cluster Rebuild**

```bash
# 1. Deploy new Kubernetes cluster (same version)
# 2. Install Velero with same configuration
# 3. Point to same S3 bucket
# 4. Restore all namespaces

velero restore create cluster-restore \
  --from-backup weekly-cluster-resources-2024-12-01-000000

# Time to recovery: < 4 hours
```

## Monitoring

### Prometheus Metrics

Velero exports metrics that are automatically scraped by Prometheus:

```promql
# Backup success rate
velero_backup_success_total{schedule="daily-critical-pvcs"}

# Backup failure count
velero_backup_failure_total

# Backup duration
velero_backup_duration_seconds{schedule="daily-critical-pvcs"}

# Last successful backup timestamp
velero_backup_last_successful_timestamp
```

### Velero Backup Alerts

The following PrometheusRule alerts monitor backup health:

**Critical Alerts:**

- **VeleroBackupFailed**: Backup failures detected in last hour
- **VeleroBackupDelayed**: No successful backup in 24+ hours — **daily schedules only** (`schedule=~"velero-daily-.*"`)
- **VeleroWeeklyBackupDelayed**: No successful backup in 8+ days — **weekly schedules only** (`schedule=~"velero-weekly-.*"`)
- **VeleroBackupStorageLocationUnavailable**: S3 storage unreachable
- **VeleroBackupMetricAbsent**: Velero metrics not being scraped

#### Why the delay alert is split by cadence

Originally a single flat 24-hour threshold covered every schedule. Once `velero-alerts` was resurrected from 198 days dormant, it immediately began firing on `velero-weekly-cluster-resources` (cron `0 3 * * 0`) — **6 days out of every 7**. The weekly backup was succeeding exactly on schedule; the threshold was simply wrong for a weekly cadence.

That matters more than the false positive itself. `VeleroBackupDelayed` is precisely the alert that should have caught the 16-day silent outage below. An alert that cries wolf 6 days a week trains you to ignore it — which recreates the original failure by a different route.

The weekly threshold is **8 days** (the 7-day interval plus a day of slack), so one missed run alerts but an on-time run never does.

:::caution Adding a new schedule
The daily rule deliberately matches only `velero-daily-.*`. If you add a schedule with a different prefix it will be **un-alerted** rather than silently mis-thresholded — a visible gap beats a wrong threshold. Add a matching rule when you add the schedule.
:::

**Warning Alerts:**

- **PVCNotCoveredByBackup**: a PVC exists in a namespace no schedule covers (`for: 6h`)
- **VeleroBackupDurationHigh**: Backup taking >30 minutes
- **VeleroVolumeSnapshotLocationUnavailable**: CSI snapshot location unavailable
- **VeleroPartialBackupFailure**: Some resources not backed up

See [kube-prometheus-stack](./kube-prometheus-stack.md) for alert configuration details.

### Check Backup Health

```bash
# Pod status
kubectl get pods -n velero

# Backup storage location status
kubectl get backupstoragelocation -n velero

# Recent backups
velero backup get

# Backup schedules
velero schedule get

# Velero server logs
kubectl -n velero logs deployment/velero
```

## Troubleshooting

### LocalStack Not Deployed

**Symptoms:**

```
BackupStorageLocation "default" is unavailable: rpc error: code = Unknown desc = Get "http://localstack.localstack:4566/": dial tcp: lookup localstack.localstack on 10.96.0.10:53: no such host
```

**Resolution:**

Deploy LocalStack first, OR reconfigure Velero for production S3 (see Backblaze B2 section above).

### General S3 Connection Issues

```bash
# Verify B2 credentials secret exists
kubectl -n velero get secret velero-b2-credentials

# Check SealedSecret status
kubectl -n velero get sealedsecret velero-b2-credentials

# Test S3 connectivity from Velero pod
kubectl -n velero exec deployment/velero -- velero backup-location get

# Check backup storage location status
kubectl get backupstoragelocation -n velero -o yaml
```

**Common B2 Issues:**

- **Invalid credentials**: Verify keyID and applicationKey are correct
- **Bucket permissions**: Ensure the application key has read/write access to the bucket
- **Region mismatch**: Check the region matches your B2 bucket location

### Backup Failing

```bash
# Check backup status
velero backup describe <backup-name> --details

# View backup logs
velero backup logs <backup-name>

# Common issues:
# 1. S3 connectivity - check s3Url and credentials
# 2. CSI snapshot issues - check VolumeSnapshot CRDs
# 3. Data mover / file-system backup: not used here (CSI snapshots only, no node-agent)
```

### Node-Agent Permission Issues (only if file-system backup is enabled)

This cluster does not run the node-agent DaemonSet (CSI snapshots only). The commands below apply only if `deployNodeAgent` is turned on for Kopia file-system backups.

```bash
# Check node-agent pods
kubectl -n velero get pods -l name=node-agent -o wide

# View node-agent logs
kubectl -n velero logs daemonset/node-agent -c node-agent --tail=100

# Verify DAC_READ_SEARCH capability is sufficient
# If permission errors persist, check:
# 1. SELinux/AppArmor policies
# 2. PodSecurityPolicy/PodSecurityStandards
# 3. hostPath mount for /var/lib/kubelet/pods
```

## Security Considerations

### Node-Agent Capabilities (if enabled)

The node-agent is not deployed in this cluster. If it is ever enabled for Kopia file-system backups, run it with **minimal Linux capabilities** instead of privileged mode:

```yaml
containerSecurityContext:
  privileged: false
  allowPrivilegeEscalation: false
  capabilities:
    add:
      - DAC_READ_SEARCH  # Bypass file read permission checks
```

**Why DAC_READ_SEARCH?**

- Allows Kopia to read PVC data from `/var/lib/kubelet/pods` regardless of file ownership
- Much safer than `privileged: true` or `SYS_ADMIN` capability
- Sufficient for file-level backup operations

**Security Comparison:**

| Configuration | Privileges | Security Risk | Recommendation |
|--------------|------------|---------------|----------------|
| `privileged: true` | All capabilities + host access | Very High | ❌ Avoid |
| `capabilities: [SYS_ADMIN]` | Broad system admin | High | ⚠️ Only if necessary |
| `capabilities: [DAC_READ_SEARCH]` | File read bypass only | Low | ✅ Recommended |

### Credential Management

**Current Implementation (SealedSecrets):**

B2 credentials are managed via SealedSecret for GitOps compatibility:

- **SealedSecret:** `manifests/base/velero/b2-credentials-sealed.yaml`
- **Decrypted Secret:** `velero-b2-credentials` in `velero` namespace
- **Kustomization:** `manifests/base/velero/kustomization.yaml`

```bash
# View credential secret (base64 encoded)
kubectl get secret velero-b2-credentials -n velero -o yaml

# Check SealedSecret status
kubectl get sealedsecret velero-b2-credentials -n velero
```

**Updating B2 Credentials:**

```bash
# 1. Create temporary secret file (DO NOT COMMIT)
cat > /tmp/velero-b2-credentials.yaml <<EOF
apiVersion: v1
kind: Secret
metadata:
  name: velero-b2-credentials
  namespace: velero
type: Opaque
stringData:
  cloud: |
    [default]
    aws_access_key_id=<NEW_B2_KEY_ID>
    aws_secret_access_key=<NEW_B2_APPLICATION_KEY>
EOF

# 2. Seal the secret
kubeseal --cert <(kubectl get secret -n kube-system \
  -l sealedsecrets.bitnami.com/sealed-secrets-key=active \
  -o jsonpath='{.items[0].data.tls\.crt}' | base64 -d) \
  --format yaml < /tmp/velero-b2-credentials.yaml > manifests/base/velero/b2-credentials-sealed.yaml

# 3. Delete temporary file and commit
rm /tmp/velero-b2-credentials.yaml
git add manifests/base/velero/b2-credentials-sealed.yaml
git commit -m "feat: Update Velero B2 credentials"
git push
```

See [Secrets Management](../security/secrets-management.md) for more details on SealedSecrets.

## Migration from LocalStack to Production S3

### Migration Status: ✅ Completed (2026-01-15)

The migration from LocalStack to Backblaze B2 has been completed successfully:

- **PR #239:** feat: Migrate Velero backups from LocalStack to Backblaze B2
- **Bucket:** velero-backups-homelab-n37
- **Region:** us-west-004
- **Credentials:** Managed via SealedSecret

### Verification Results

```bash
# BackupStorageLocation status
$ kubectl get backupstoragelocation -n velero
NAME      PHASE       LAST VALIDATED   AGE   DEFAULT
default   Available   1s               17d   true

# Test backup completed successfully
$ velero backup create test-b2-migration --include-namespaces velero --wait
Backup completed with status: Completed
Items backed up: 54
```

### Migration Reference (For Future Providers)

If you need to migrate to a different S3 provider in the future:

**Step 1: Create SealedSecret for new credentials**

```bash
# Create temporary secret
cat > /tmp/velero-new-credentials.yaml <<EOF
apiVersion: v1
kind: Secret
metadata:
  name: velero-new-credentials
  namespace: velero
type: Opaque
stringData:
  cloud: |
    [default]
    aws_access_key_id=<NEW_KEY_ID>
    aws_secret_access_key=<NEW_SECRET_KEY>
EOF

# Seal and commit
kubeseal ... < /tmp/velero-new-credentials.yaml > manifests/base/velero/new-credentials-sealed.yaml
rm /tmp/velero-new-credentials.yaml
```

**Step 2: Update values.yaml**

```yaml
configuration:
  backupStorageLocation:
    - name: default
      provider: aws
      bucket: <new-bucket-name>
      config:
        region: <new-region>
        s3Url: <new-s3-endpoint>

credentials:
  useSecret: true
  existingSecret: "velero-new-credentials"
```

**Step 3: Update kustomization.yaml and deploy**

```bash
git add manifests/base/velero/
git commit -m "feat: Migrate Velero to new S3 provider"
git push
```

## Testing Procedures

### Test 1: ConfigMap Backup/Restore

```bash
# Create test data
kubectl create namespace velero-test
kubectl -n velero-test create configmap test-data --from-literal=foo=bar

# Backup
velero backup create test-configmap \
  --include-namespaces velero-test \
  --wait

# Delete namespace
kubectl delete namespace velero-test

# Restore
velero restore create test-restore \
  --from-backup test-configmap \
  --wait

# Verify
kubectl -n velero-test get configmap test-data -o yaml

# Cleanup
kubectl delete namespace velero-test
```

### Test 2: PVC Backup/Restore

:::danger Scope a restore test wrongly and it fails for the wrong reason
A restore limited to `persistentvolumeclaims,persistentvolumes` **will fail**, and it fails in a way that looks exactly like data loss:

```
ProvisioningFailed: error getting handle for DataSource Type VolumeSnapshot by Name
  <handle>: volumesnapshots.snapshot.storage.k8s.io "<handle>" not found
```

The PVC sits `Pending` forever. Nothing is wrong with the backup — the restore simply excluded the `VolumeSnapshot` and `VolumeSnapshotContent` objects that Velero must recreate **first**, before the PVC referencing them can bind.

This produced a false "backups are unrestorable" conclusion on 2026-09-07. Always include the snapshot resources:

```yaml
includedResources:
  - persistentvolumeclaims
  - persistentvolumes
  - volumesnapshots.snapshot.storage.k8s.io          # required
  - volumesnapshotcontents.snapshot.storage.k8s.io   # required
```

Or omit `includedResources` entirely and let Velero restore everything in the backup.
:::

:::tip A restore is not verified until you read the data
`Restore: Completed` and `PVC: Bound` prove the plumbing worked, not that the bytes arrived. Mount the restored PVC in a throwaway pod and check the contents — for a database, an integrity check plus row counts:

```bash
kubectl -n <restore-ns> exec verify-pod -- \
  sqlite3 /app/data/kuma.db "pragma integrity_check; select count(*) from monitor;"
```

Note that Gatekeeper will reject a bare debug pod here — this cluster requires the `app.kubernetes.io/name` label and explicit resource limits on every pod.
:::

For comprehensive PVC testing procedures, see `manifests/base/velero/README.md` in the homelab repository.

**Example PVC Test:**

```bash
# Create test namespace and PVC
kubectl create namespace velero-test

cat <<EOF | kubectl apply -f -
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: test-pvc
  namespace: velero-test
spec:
  accessModes:
    - ReadWriteOnce
  storageClassName: synology-iscsi-retain
  resources:
    requests:
      storage: 1Gi
EOF

# Create pod with data
kubectl run test-pod -n velero-test --image=busybox --restart=Never \
  --overrides='{"spec":{"containers":[{"name":"busybox","image":"busybox","command":["/bin/sh","-c","echo test-data > /data/test.txt && sleep 3600"],"volumeMounts":[{"name":"data","mountPath":"/data"}]}],"volumes":[{"name":"data","persistentVolumeClaim":{"claimName":"test-pvc"}}]}}'

# Backup with CSI snapshots
velero backup create test-pvc-backup \
  --include-namespaces velero-test \
  --snapshot-volumes=true \
  --wait

# Check VolumeSnapshot was created
kubectl get volumesnapshot -n velero-test

# Delete namespace
kubectl delete namespace velero-test

# Restore
velero restore create test-pvc-restore \
  --from-backup test-pvc-backup \
  --wait

# Verify data
kubectl -n velero-test exec test-pod -- cat /data/test.txt

# Cleanup
kubectl delete namespace velero-test
```

## Best Practices

1. **Test Restores Regularly**: Monthly disaster recovery drills
2. **Monitor Backup Success**: Check Prometheus metrics and AlertManager notifications
3. **Verify S3 Storage**: Monthly audit of S3 bucket and costs
4. **Update Retention Policies**: Adjust based on compliance and storage requirements
5. **Document Procedures**: Keep disaster recovery runbooks up-to-date
6. **Plan for Growth**: Monitor backup sizes and adjust resources accordingly
7. **Secure Credentials**: Use git-crypt, Vault, or external secret management for production
8. **Test Production Migration**: Validate S3 migration before relying on it

## Known Issues and Solutions

### Issue 1: Velero v1.17 Breaking Change - `--keep-latest-maintenance-jobs` Flag Removed

**Date Noted:** 2026-01-23
**Severity:** Critical (pod crash)
**Status:** Resolved

**Symptoms:**

- Velero pod in `CrashLoopBackOff` after upgrading to chart v11.x
- Error in logs: `Error: unknown flag: --keep-latest-maintenance-jobs`

**Root Cause:**

The `--keep-latest-maintenance-jobs` CLI flag was deprecated in Velero v1.14 and removed in v1.17. The Helm chart v11.x uses a ConfigMap-based approach instead (`--repo-maintenance-job-configmap`).

**Solution:**

If ArgoCD isn't picking up the new chart version from git (still showing old targetRevision), recreate the ArgoCD Application:

```bash
# Delete and recreate the ArgoCD Application to force sync
kubectl delete application velero -n argocd
kubectl apply -f manifests/applications/velero.yaml

# Wait for sync and verify
kubectl get application velero -n argocd
velero backup-location get
```

**Configuration Change:**

The new Helm chart uses `configuration.repositoryMaintenanceJob.repositoryConfigData` in values.yaml instead of CLI flags:

```yaml
configuration:
  repositoryMaintenanceJob:
    repositoryConfigData:
      global:
        keepLatestMaintenanceJobs: 3  # Previously a CLI flag
```

**Related PRs:**

- homelab#271: Velero major update to v11.3.2

---

### Issue 2: snapshot-controller v8.x VolumeSnapshot Failures

**Date Noted:** 2026-01-05
**Severity:** Critical (backup failure)
**Status:** Resolved by downgrading to v6.3.1

**Symptoms:**

- All VolumeSnapshots stuck with `READYTOUSE: false`
- Velero backups showing `PartiallyFailed` status
- Error message: `VolumeSnapshotContent is invalid: spec: Invalid value: sourceVolumeMode is required once set`
- VolumeSnapshotContent objects unable to be updated by snapshot-controller

**Root Cause:**

snapshot-controller v8.2.0 has strict immutability validation on the `sourceVolumeMode` field. When the controller attempts to add annotations to VolumeSnapshotContent objects during snapshot creation, the Kubernetes API server rejects the updates due to field validation rules that treat any update as potentially modifying the immutable field.

This is a known issue with the v8.x series: [kubernetes-csi/external-snapshotter#866](https://github.com/kubernetes-csi/external-snapshotter/issues/866)

**Investigation Commands:**

```bash
# Check VolumeSnapshot status
kubectl get volumesnapshot -A

# Describe failed snapshot
kubectl describe volumesnapshot -n default <snapshot-name>

# Check snapshot-controller version
kubectl get deployment -n synology-csi snapshot-controller -o yaml | grep "image:"

# View snapshot-controller logs
kubectl logs -n synology-csi deployment/snapshot-controller
```

**Solution:**

Downgrade to snapshot-controller v8.2.1 or v7.0.2, which are stable and compatible with Kubernetes 1.35:

**Step 1: Clean up stuck VolumeSnapshot resources**

```bash
# Remove finalizers to allow deletion
kubectl patch volumesnapshot -n <namespace> <snapshot-name> \
  -p '{"metadata":{"finalizers":null}}' --type=merge

# Repeat for all stuck VolumeSnapshotContent objects
kubectl patch volumesnapshotcontent <snapcontent-name> \
  -p '{"metadata":{"finalizers":null}}' --type=merge
```

**Step 2: Update snapshot-controller version**

In `manifests/base/synology-csi/kustomization.yaml`:

```yaml
resources:
  - github.com/kubernetes-csi/external-snapshotter/client/config/crd?ref=v7.0.2
  - github.com/kubernetes-csi/external-snapshotter/deploy/kubernetes/snapshot-controller?ref=v7.0.2
```

**Step 3: Deploy and verify**

```bash
# ArgoCD will auto-sync
argocd app sync synology-csi

# Wait for new snapshot-controller pods
kubectl get pods -n synology-csi -l app.kubernetes.io/name=snapshot-controller

# Test VolumeSnapshot creation
kubectl apply -f - <<EOF
apiVersion: snapshot.storage.k8s.io/v1
kind: VolumeSnapshot
metadata:
  name: test-snapshot
  namespace: default
spec:
  volumeSnapshotClassName: synology-snapshot-class
  source:
    persistentVolumeClaimName: <your-pvc-name>
EOF

# Verify snapshot reaches READYTOUSE: true
kubectl get volumesnapshot -n default test-snapshot
```

**Expected Result:**

- VolumeSnapshots reach `READYTOUSE: true` in 8-10 seconds
- Velero backups complete with status `Completed` (not `PartiallyFailed`)
- CSI snapshots: `csiVolumeSnapshotsCompleted: 3`, `Errors: 0`

**Related PRs:**

- homelab#189: Downgrade snapshot-controller to v7.0.2 for stability
- homelab#188: Add snapshot-controller to Synology CSI deployment (introduced issue)
- homelab#187: Configure Velero to use CSI snapshots only

---

### Issue 3: LocalStack Connection Required for Initial Deployment

**Date Noted:** 2025-12-27
**Severity:** Medium (deployment blocker)

**Symptoms:**

- Velero pod fails to start if LocalStack is not deployed first
- BackupStorageLocation shows "Unavailable"

**Root Cause:**

- Default `values.yaml` is configured for LocalStack testing
- Velero validates S3 connectivity on startup

**Solution:**

- Deploy LocalStack before Velero (for testing), OR
- Configure production S3 credentials before first deployment

**Related PRs:**

- homelab#149: Deploy Velero with Kopia file-level backup support

---

## Related Documentation

- [kube-prometheus-stack](./kube-prometheus-stack.md) - Velero backup alerts
- [Monitoring Overview](../monitoring/overview.md)
- [ArgoCD](./argocd.md)
- [Storage Configuration](../storage/synology-csi.md)

## References

- [Velero Documentation](https://velero.io/docs/)
- [Velero CSI Snapshot Support](https://velero.io/docs/main/csi/)
- [Velero File System Backup (Kopia)](https://velero.io/docs/v1.15/file-system-backup/)
- [Backblaze B2 with Velero](https://www.backblaze.com/blog/kubernetes-backups-with-backblaze-b2-and-velero/)

---

**Last Updated:** 2026-12-19
