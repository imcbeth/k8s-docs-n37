---
title: "Synology CSI Driver"
description: "Container Storage Interface driver for Synology NAS iSCSI storage"
---

# Synology CSI Driver

The Synology CSI (Container Storage Interface) driver enables Kubernetes to provision persistent volumes on Synology NAS devices using iSCSI protocol.

## Overview

- **Namespace:** `synology-csi`
- **Protocol:** iSCSI
- **NAS Device:** Synology DS925+ at 10.0.1.204
- **Deployment:** Managed by ArgoCD
- **Sync Wave:** `-30` (deploys after networking, before applications)

## Purpose

The Synology CSI driver provides:

- Dynamic volume provisioning
- Persistent storage for stateful applications
- Volume expansion capabilities
- Snapshot support
- Integration with Synology DSM storage management

## Storage Classes

The cluster provides four storage classes with different characteristics:

### synology-iscsi-retain (Default)

**Use Case:** Production data that should be preserved

```yaml
storageClassName: synology-iscsi-retain
```

**Configuration:**

- **Location:** `/volume2` (HDD storage pool)
- **Filesystem:** btrfs
- **Reclaim Policy:** Retain (PV kept after PVC deletion)
- **Volume Expansion:** Enabled
- **Default:** ✅ Yes

**When to Use:**

- Database persistent volumes
- Application state that must be preserved
- Any critical data requiring manual cleanup

### synology-iscsi-delete

**Use Case:** Temporary or development data

```yaml
storageClassName: synology-iscsi-delete
```

**Configuration:**

- **Location:** `/volume2` (HDD storage pool)
- **Filesystem:** btrfs
- **Reclaim Policy:** Delete (PV auto-deleted with PVC)
- **Volume Expansion:** Enabled
- **Default:** ❌ No

**When to Use:**

- Development environments
- Cache storage
- Temporary data that can be recreated
- Testing and experimentation

### synology-iscsi-retain-ssd

**Use Case:** High-performance production storage

```yaml
storageClassName: synology-iscsi-retain-ssd
```

**Configuration:**

- **Location:** `/volume4` (SSD storage pool)
- **Filesystem:** btrfs
- **Reclaim Policy:** Retain
- **Volume Expansion:** Enabled
- **Default:** ❌ No

**When to Use:**

- High-IOPS database workloads
- Performance-critical applications
- Frequently accessed data
- Low-latency requirements

### synology-iscsi-delete-ssd

**Use Case:** High-performance temporary storage

```yaml
storageClassName: synology-iscsi-delete-ssd
```

**Configuration:**

- **Location:** `/volume4` (SSD storage pool)
- **Filesystem:** btrfs
- **Reclaim Policy:** Delete
- **Volume Expansion:** Enabled
- **Default:** ❌ No

**When to Use:**

- High-performance cache layers
- Temporary high-speed storage
- Performance testing
- Build caches

## Architecture

### Components

**CSI Controller:**

- Handles volume provisioning and deletion
- Manages snapshots and cloning
- Communicates with Synology DSM API
- Runs as a Deployment (1 replica)
- Containers: csi-provisioner, csi-attacher, csi-resizer, csi-plugin (all with resource limits)

**CSI Node Driver:**

- Runs on every Kubernetes node (DaemonSet)
- Mounts iSCSI volumes to pods
- Handles volume attach/detach operations
- Manages local mount points
- Containers: csi-driver-registrar, csi-plugin (all with resource limits)

**Snapshotter:**

- Enables volume snapshots via snapshot-controller
- Creates point-in-time copies
- Supports snapshot-based backups
- Containers: csi-snapshotter, csi-plugin, snapshot-controller (all with resource limits)

:::info Resource Limits (2026-02-14, updated 2026-02-27)
Resource limits were added to all containers across the controller, node, and snapshotter components (PR #451) to comply with Gatekeeper's `require-resource-limits` policy. The snapshot-controller uses a Kustomize strategic merge patch since it's sourced from a remote GitHub reference.

**Important:** The patch must use `namespace: kube-system` (the upstream resource's original namespace), not the kustomization's `namespace: synology-csi` override. Kustomize resolves patches before applying namespace transformation (PR #478).
:::

## Version History

### Current Versions (2026-11-28)

| Component | Version | Notes |
|-----------|---------|-------|
| synology-csi | **v1.3.1** | Upgraded 2026-10-08 — latest **published** release; see below |
| csi-attacher | v4.13.1 | Renovate-managed |
| csi-node-driver-registrar | v2.18.1 | Renovate-managed |
| csi-provisioner | v6.4.1 | Renovate-managed |
| csi-resizer | v2.3.1 | Renovate-managed |
| csi-snapshotter | v8.7.1 | Renovate-managed |
| snapshot-controller | v8.6.0 image | kustomize `?ref=v8.7.1` (CRDs v8.7.1); upstream's v8.7.1 manifests still pin the v8.6.0 controller image |

The driver is deliberately excluded from Renovate (`ignoreDeps`); the sidecars are not. That
asymmetry is intentional — see [Why the driver is pinned out of Renovate](#why-the-driver-is-pinned-out-of-renovate).

#### v1.3.0 → v1.3.1 (2026-10-08)

Upgraded in two stages — controller + snapshotter first, node plugin second — because the
2026-01-07 regression was in the **node plugin** while the controller was fine, and the fix at
the time was "v1.2.0 node plugin, sidecars upgraded". Controller-ahead-of-node is therefore a
configuration this cluster has already run in production.

A node-plugin fault breaks **new** mounts only; established mounts live in the host kernel and
keep working. That bounded blast radius is what made the node half safe to attempt.

What the upgrade actually bought, measured by scanning both images rather than read off the
release notes:

| Image | Alpine criticals | Go binary criticals | Total |
|---|---|---|---|
| v1.3.0 | 2 (`libwbclient 4.22.8-r0`) | 3 | **5** |
| v1.3.1 | 0 | 3 | **3** |

The three remaining are `grpc v1.56.3` and `stdlib v1.21.4` (×2), vendored into the driver
binary. They need an upstream rebuild and cannot be fixed from this repo.

v1.3.1's only functional change is *"HTTPS certificate verification enabled by default for
DSM"*. This cluster's `client-info` uses `https: false` on port 5000, so there is no TLS and
nothing to verify — the change does not apply here. **If you ever switch the DSM connection to
HTTPS with a self-signed certificate, this becomes a breaking change.**

#### v1.4.0 is not installable, and would break mounts if it were

:::danger Two separate traps in one version
**1. The image was never published.** The v1.4.0 GitHub release exists (2026-09-15, with "fixed
data read errors" and XFS snapshot support), but `synology/synology-csi` tags on Docker Hub end
at `v1.3.1`. A release note is not proof of an installable image — check the registry tag list
before planning an upgrade.

**2. It changes the runtime user.** v1.3.1 and earlier run as root (image config `User` is
null). v1.4.0 declares `USER 1000`, and **`privileged: true` does not change the runtime user** —
upstream had to add `runAsUser: 0` to their `node.yml` for exactly this reason. The vendored
`node.yml` in this cluster carries only `privileged: true`, so bumping the tag alone would run
the node plugin as uid 1000 and fail every mount and format.

**Any future move to v1.4.0+ must add `runAsUser: 0` to the `csi-plugin` container in the same
commit.**
:::

#### Why the driver is pinned out of Renovate

`synology/synology-csi` sits in Renovate's `ignoreDeps`. The reasoning used to be general — the
driver underpins every PVC, and a v1.2.1 node-plugin regression once forced a rollback — but
v1.4.0 makes it concrete: **a Renovate PR is a bare tag bump**, and a bare tag bump to v1.4.0 is
precisely the change that breaks mounts. The sidecars stay Renovate-managed because they are
independently versioned and do not carry this coupling.

### Upgrade Notes

#### v1.2.1 Node Plugin Configuration (2026-01-12)

Synology CSI v1.2.1 changed how it locates the `iscsiadm` binary for Talos Linux compatibility. Without explicit configuration, new PVC mounts fail.

**Required Configuration:**

The node plugin must include these arguments:

```yaml
args:
  - --nodeid=$(KUBE_NODE_NAME)
  - --endpoint=$(CSI_ENDPOINT)
  - --client-info
  - /etc/synology/client-info.yml
  - --log-level=info
  - --chroot-dir=/host           # Required for v1.2.1+
  - --iscsiadm-path=/usr/sbin/iscsiadm  # Path on host filesystem
```

**References:**

- [GitHub Issue #111](https://github.com/SynologyOpenSource/synology-csi/issues/111) - Mount failure report
- [GitHub Issue #89](https://github.com/SynologyOpenSource/synology-csi/issues/89) - Configuration fix

#### Snapshot-Controller v8.x Upgrade (2026-01-11)

The snapshot-controller was upgraded from v6.3.1 to v8.2.1. This requires updated RBAC permissions.

**RBAC Requirements for v8.x:**

The CSI snapshotter ClusterRole must include `patch` verb for volumesnapshotcontents:

```yaml
rules:
  - apiGroups: ["snapshot.storage.k8s.io"]
    resources: ["volumesnapshotcontents"]
    verbs: ["get", "list", "watch", "update", "patch"]  # patch added
  - apiGroups: ["snapshot.storage.k8s.io"]
    resources: ["volumesnapshotcontents/status"]
    verbs: ["update", "patch"]  # patch added
  - apiGroups: ["groupsnapshot.storage.k8s.io"]  # New API group
    resources: ["volumegroupsnapshotcontents", "volumegroupsnapshotclasses"]
    verbs: ["get", "list", "watch", "update", "patch"]
```

## Network Configuration

### iSCSI Connection

- **NAS IP:** 10.0.1.204
- **Protocol:** iSCSI (TCP port 3260)
- **Authentication:** CHAP (credentials in secret)
- **Network:** Direct connection via cluster network

### Requirements

**Kubernetes Nodes:**

- `open-iscsi` package installed
- `iscsid` service running
- iSCSI initiator configured

**Verify on nodes:**

```bash
# Check iscsid service
sudo systemctl status iscsid

# Verify iSCSI tools installed
which iscsiadm

# List iSCSI sessions
sudo iscsiadm -m session
```

## Deployment Configuration

### Application Manifest

**Location:** `manifests/applications/synology-csi.yaml`

```yaml
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: synology-csi
  namespace: argocd
  annotations:
    argocd.argoproj.io/sync-wave: "-30"
spec:
  project: infrastructure
  source:
    path: manifests/base/synology-csi
    repoURL: git@github.com:imcbeth/homelab.git
    targetRevision: HEAD
  destination:
    server: https://kubernetes.default.svc
    namespace: synology-csi
  syncPolicy:
    automated:
      prune: true
      selfHeal: true
```

### Base Manifests

**Location:** `manifests/base/synology-csi/`

**Files:**

- `namespace.yml` - Namespace definition
- `controller.yml` - CSI controller deployment
- `node.yml` - CSI node DaemonSet
- `csi-driver.yml` - CSIDriver resource
- `storage-class.yml` - Four storage class definitions
- `configs/` - ConfigMaps and Secrets
- `snapshotter/` - Snapshot controller (optional)

## Using Persistent Volumes

### Creating a PVC

**Example with default storage class:**

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: my-app-data
  namespace: default
spec:
  accessModes:
    - ReadWriteOnce
  resources:
    requests:
      storage: 10Gi
  # storageClassName not specified = uses default (synology-iscsi-retain)
```

**Example with specific storage class:**

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: postgres-data
  namespace: default
spec:
  accessModes:
    - ReadWriteOnce
  storageClassName: synology-iscsi-retain-ssd  # Use SSD storage
  resources:
    requests:
      storage: 50Gi
```

### Using PVC in Pod

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: my-app
spec:
  containers:
  - name: app
    image: my-app:latest
    volumeMounts:
    - name: data
      mountPath: /data
  volumes:
  - name: data
    persistentVolumeClaim:
      claimName: my-app-data
```

### Access Modes

**ReadWriteOnce (RWO):**

- Volume can be mounted read-write by a single node
- Most common for databases and stateful apps
- Supported by iSCSI

**ReadOnlyMany (ROX):**

- Volume can be mounted read-only by many nodes
- Supported by iSCSI

**ReadWriteMany (RWX):**

- Volume can be mounted read-write by many nodes
- **NOT supported** by iSCSI (use NFS for RWX)

## Volume Operations

### Expanding a Volume

Volumes can be expanded by editing the PVC:

```bash
# Edit PVC to increase size
kubectl edit pvc my-app-data

# Change storage request:
spec:
  resources:
    requests:
      storage: 20Gi  # Increased from 10Gi
```

**Notes:**

- Volume can only be expanded, not shrunk
- Pod may need restart to recognize new size
- Filesystem will be automatically resized

### Viewing Volumes

```bash
# List PVCs
kubectl get pvc -A

# List PVs
kubectl get pv

# Describe PVC
kubectl describe pvc my-app-data

# Check volume details
kubectl get pv <pv-name> -o yaml
```

### Deleting Volumes

**With Retain policy:**

```bash
# Delete PVC (PV remains)
kubectl delete pvc my-app-data

# PV status changes to Released
kubectl get pv

# Manually delete PV when ready
kubectl delete pv <pv-name>

# Clean up iSCSI LUN on Synology DSM
```

**With Delete policy:**

```bash
# Delete PVC (PV and iSCSI LUN auto-deleted)
kubectl delete pvc my-app-data
```

## Volume Snapshots

### Creating a Snapshot

```yaml
apiVersion: snapshot.storage.k8s.io/v1
kind: VolumeSnapshot
metadata:
  name: my-app-snapshot
  namespace: default
spec:
  volumeSnapshotClassName: synology-snapshot-class
  source:
    persistentVolumeClaimName: my-app-data
```

### Restoring from Snapshot

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: my-app-data-restored
spec:
  accessModes:
    - ReadWriteOnce
  storageClassName: synology-iscsi-retain
  dataSource:
    name: my-app-snapshot
    kind: VolumeSnapshot
    apiGroup: snapshot.storage.k8s.io
  resources:
    requests:
      storage: 10Gi
```

## Monitoring Storage

### Check CSI Driver Status

```bash
# CSI controller pod
kubectl get pods -n synology-csi | grep controller

# CSI node pods (should be one per node)
kubectl get pods -n synology-csi | grep node

# View controller logs
kubectl logs -n synology-csi deployment/synology-csi-controller -c csi-provisioner

# View node driver logs
kubectl logs -n synology-csi daemonset/synology-csi-node -c csi-driver
```

### Storage Capacity

```bash
# Total PV capacity
kubectl get pv -o custom-columns=NAME:.metadata.name,CAPACITY:.spec.capacity.storage,STORAGECLASS:.spec.storageClassName

# PVC usage (requires metrics-server)
kubectl top pvc -A
```

### Synology DSM

**Web UI:** `https://10.0.1.204:5001`

**Storage Manager:**

- View iSCSI LUNs
- Monitor storage pool capacity
- Check disk health
- Review snapshot usage

## Troubleshooting

### PVC Stuck in Pending

**Check PVC events:**

```bash
kubectl describe pvc <pvc-name>
```

**Common causes:**

- CSI controller not running
- Synology NAS unreachable
- Storage pool out of space
- Authentication failure
- Invalid storage class

**Verify CSI pods:**

```bash
kubectl get pods -n synology-csi
```

### Volume Mount Failures

**Check pod events:**

```bash
kubectl describe pod <pod-name>
```

**Common causes:**

- iSCSI initiator not running on node
- Network connectivity to NAS
- Volume already attached to another node
- Filesystem corruption

**Verify iSCSI sessions on node:**

```bash
# SSH to the node
sudo iscsiadm -m session
```

### fsGroup Race Condition with Transient Files

**Error message:**

```
MountVolume.SetUp failed for volume "pvc-xxx" : applyFSGroup failed for vol xxx:
lstat /var/lib/kubelet/pods/.../grafana.db-journal: no such file or directory
```

**Cause:** Kubernetes applies fsGroup ownership recursively to all files in a mounted volume. If a transient file (like SQLite's `.db-journal`) is deleted between directory listing and the `lstat` call, the mount fails.

**Solution:** Add `fsGroupChangePolicy: OnRootMismatch` to the pod's securityContext:

```yaml
spec:
  securityContext:
    fsGroup: 472
    fsGroupChangePolicy: OnRootMismatch  # Only apply fsGroup at root
```

This tells Kubernetes to skip recursive ownership changes unless the root directory ownership is incorrect, avoiding race conditions with transient files.

**Affected workloads:**

- Grafana (SQLite database with journal files)
- Any application using SQLite or similar databases with transient files
- Applications that create/delete files during startup

---

### iscsiadm "No such file or directory" Error (v1.2.1)

**Error message:**

```
MountVolume.SetUp failed: env: can't execute 'iscsiadm': No such file or directory (exit status 127)
```

**Cause:** Synology CSI v1.2.1 changed how it locates the `iscsiadm` binary. Without explicit configuration, the container cannot find the host's iscsiadm.

**Solution:** Add these arguments to the CSI node plugin container:

```yaml
args:
  - --chroot-dir=/host
  - --iscsiadm-path=/usr/sbin/iscsiadm
```

**Verify fix:**

```bash
# Check node plugin args
kubectl get daemonset synology-csi-node -n synology-csi \
  -o jsonpath='{.spec.template.spec.containers[?(@.name=="csi-plugin")].args}'

# Test PVC mount by restarting a pod
kubectl delete pod <pod-with-pvc>
```

**Reference:** See [Version History](#version-history) for full configuration details.

### VolumeSnapshot Stuck with Finalizers

**Symptoms:** VolumeSnapshot shows `READYTOUSE: false` and cannot be deleted.

**Solution:**

```bash
# Remove finalizers to allow deletion
kubectl patch volumesnapshot -n <namespace> <snapshot-name> \
  -p '{"metadata":{"finalizers":null}}' --type=merge

# Also patch the VolumeSnapshotContent if needed
kubectl patch volumesnapshotcontent <content-name> \
  -p '{"metadata":{"finalizers":null}}' --type=merge
```

### Volume Not Expanding

**Check PVC status:**

```bash
kubectl describe pvc <pvc-name>
```

**Steps:**

1. Verify allowVolumeExpansion: true in storage class
2. Check CSI controller logs
3. Restart pod using the PVC
4. Verify filesystem resized inside container

### CSI Driver Not Working

**Check node prerequisites:**

```bash
# On each Kubernetes node
sudo systemctl status iscsid
sudo systemctl status open-iscsi
which iscsiadm
```

**Restart CSI pods:**

```bash
kubectl rollout restart deployment/synology-csi-controller -n synology-csi
kubectl rollout restart daemonset/synology-csi-node -n synology-csi
```

## Current Usage

### Critical Volumes

**Prometheus Metrics Storage:**

- **PVC:** `prometheus-kube-prometheus-stack-prometheus-db-...`
- **Size:** 50Gi
- **Class:** synology-iscsi-retain
- **Purpose:** Long-term metrics retention
- **Status:** CRITICAL - do not delete

### Viewing All PVCs

```bash
kubectl get pvc -A --sort-by=.spec.resources.requests.storage
```

## Performance Considerations

### Raspberry Pi Cluster

**Network:**

- Gigabit Ethernet on all 5 Pi nodes
- iSCSI over standard network
- Typical throughput: 100-300 MB/s
- Latency: 1-5ms

**Storage Pools:**

- `/volume2` (HDD): Higher capacity, lower IOPS
- `/volume4` (SSD): Lower capacity, higher IOPS

**Optimization:**

- Use SSD storage class for databases
- Use HDD storage class for bulk data
- Enable btrfs compression for better efficiency
- Monitor NAS network utilization

## Security

### Authentication

- CHAP authentication for iSCSI
- Credentials managed via SealedSecret (`manifests/base/synology-csi/client-info-sealed.yaml`)
- SealedSecrets safely stored in Git, decrypted at runtime by Sealed Secrets controller

See [Secrets Management](../security/secrets-management.md) for details on managing SealedSecrets.

### Network Security

- iSCSI traffic on trusted cluster network
- No exposure to external networks
- NAS firewall restricts access to cluster nodes

### Access Control

- CSI driver has specific RBAC permissions
- Service accounts scoped to synology-csi namespace
- No privileged access outside of storage operations

## Backup Strategy

### Volume Snapshots

- Use VolumeSnapshot CRD for point-in-time copies
- Snapshots stored on Synology NAS
- Minimal space usage with btrfs CoW

### Synology Snapshots

- Additional snapshot layer in DSM
- Scheduled snapshots via Snapshot Replication
- Protects against accidental deletion

### Offsite Backup

- Synology Hyper Backup for offsite replication
- Critical PVs should be backed up regularly
- Test restore procedures periodically

## Related Documentation

- [ArgoCD Application Management](../applications/argocd.md)
- [kube-prometheus-stack Storage](../applications/kube-prometheus-stack.md)
- [Monitoring Overview](../monitoring/overview.md)

## References

- [Synology CSI Driver GitHub](https://github.com/SynologyOpenSource/synology-csi)
- [Kubernetes CSI Documentation](https://kubernetes-csi.github.io/)
- [Synology DSM Documentation](https://www.synology.com/en-us/support/documentation)

---

**Last Updated:** 2026-12-19
