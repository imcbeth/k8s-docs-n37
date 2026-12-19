---
title: "Cluster Configuration"
description: "Current cluster component versions, upgrade history, and post-installation configuration"
---

# Cluster Configuration

## Current version state (as of 2026-12-19)

| Component | Version | Notes |
|---|---|---|
| **Kubernetes** | **v1.37.3** | Upgraded 2026-12-05 from v1.36.3 via kubeadm |
| kubelet (all 5 nodes) | v1.37.3-1.1 | apt-managed, hold-pinned |
| kube-apiserver / -scheduler / -controller-manager | v1.37.3 | Static pods on control-plane |
| kube-proxy | v1.37.3 | DaemonSet |
| CoreDNS | v1.14.6 | Bumped by kubeadm during the 1.37 upgrade (was v1.14.2) |
| etcd | 3.7.0-0 | Bumped by kubeadm during the 1.37 upgrade (was 3.6.8-0) |
| containerd | 2.2.1 | Unchanged through k8s minor bumps; runc 1.4.0 |
| CNI: Calico (via Tigera Operator) | v3.33.1 | Operator v1.44.1; upgraded 2026-11-28 as a 1.37 prerequisite |
| Ambient mesh: Istio | 1.31.6 | 1.31.4 on 2026-11-28, 1.31.6 on 2026-12-19; 1.31 supports k8s 1.32–1.37 |
| OS (all nodes) | Ubuntu 24.04.5 LTS | ARM64 |
| Kernel (all nodes) | 6.8.0-1068-raspi | Applied 2026-11-22; reboot-required clear on all 5 |

See [Hardware](../getting-started/hardware.md) for the per-node breakdown.

## Kubernetes upgrade procedure

The current runbook lives in the homelab repo at `runbooks/k8s-1.37-upgrade.md` (1.36 → 1.37; `runbooks/k8s-1.36-upgrade.md` is the previous one). Re-use its shape for future minor bumps.

**Summary of the kubeadm upgrade path:**

1. **Pre-flight audit** against the target-version urgent-upgrade-notes. Grep the cluster for any deprecated APIs / values / metrics that the release notes call out.
2. **Take a Velero backup within 24h** of starting.
3. **Switch apt repo** from `v1.<old>/deb` to `v1.<new>/deb` on the control-plane node.
4. **Install target kubeadm** (`apt-mark unhold kubeadm && apt-get install kubeadm=<version>`).
5. **`kubeadm upgrade plan`** — dry-run report; verify the proposed CoreDNS/etcd bumps look sane.
6. **Stop the Tigera operator** (Argo CD auto-sync off, scale to 0) until the control plane is back. See [Tigera operator start-up race](#tigera-operator-start-up-race) below.
7. **`kubeadm upgrade apply v<version>`** on control-plane. Static pods (apiserver, scheduler, controller-manager, etcd) roll automatically. Re-check `--bind-address` on the scheduler and controller-manager afterwards.
8. **Drain control-plane**, upgrade `kubelet` + `kubectl`, restart kubelet, uncordon. Then start the operator again and restore auto-sync.
9. **Per worker (rolling one at a time):**
   - Drain
   - Switch apt repo + install kubeadm
   - `kubeadm upgrade node`
   - Install kubelet + kubectl, restart kubelet
   - Uncordon
   - Observe ~5-10 min before moving to the next, and run `scripts/calico-ipam-check.py`
10. **Post-upgrade validation:** all nodes on the new version, ArgoCD 100% Synced+Healthy, no PVC RO cascades, alerts inactive, Prometheus target count back to its pre-upgrade number.

**Rollback:** feasible via apt re-pin to the previous version IF caught before etcd data-schema evolves significantly. Full etcd restore from Velero is the fallback.

## Upgrade history

| Date | From | To | Notes |
|---|---|---|---|
| 2026-12-05 | v1.36.3 | v1.37.3 | One incident: the Tigera operator restarted during the control-plane restart and flipped Calico to v3 CRD mode on three nodes (two duplicate pod IPs). Recovered the same day; see below. kube-scheduler/-controller-manager `--bind-address` reverted again and was restored. |
| 2026-07-30 | v1.35.0 | v1.36.3 | ~35 min total. Zero incidents, zero rollbacks. Pre-flight showed 0 incompatibilities. |
| _(earlier)_ | prior versions | v1.35.0 | See git history of `runbooks/` in the homelab repo |

## Cluster-specific quirks to know

### Tigera operator start-up race

Tigera operator v1.44.1 (Calico 3.33) chooses its Calico API group once, when it starts, from API discovery. If it starts while kube-apiserver is itself restarting, discovery can show `projectcalico.org/v3` without `crd.projectcalico.org/v1`, and the operator switches Calico to **v3 CRD mode**. It creates 22 `<plural>.projectcalico.org` CRDs and re-renders calico-node with `CALICO_API_GROUP=projectcalico.org/v3`. Nodes in that mode allocate pod IPs from an empty IPAM store, so pod IPs can be duplicated while every node reports Ready.

That happened during the 1.37.3 upgrade. Hence the step that stops the operator for the control-plane restart, and `scripts/calico-ipam-check.py` in the homelab repo, which compares every pod IP with the v1 IPAM. The recovery procedure is in the runbook, under _If the operator flips to v3 anyway_.

### kubeadm reverts `--bind-address`

`kubeadm upgrade apply` regenerates the static pod manifests from the `kubeadm-config` ConfigMap. Hand edits to `/etc/kubernetes/manifests/*.yaml` are lost, and `--bind-address=0.0.0.0` on kube-scheduler and kube-controller-manager (needed for their Prometheus targets) went back to `127.0.0.1` in both the 1.36 and 1.37 upgrades. The durable fix is `extraArgs` in the ClusterConfiguration.

### PVC RO cascade risk during drain

Each worker drain detaches all its RWO iSCSI PVCs. iSCSI reattach on the target node has historically been the flaky path (2026-06-04 + 2026-06-21 incidents). The `pvc-ro-remediator` DaemonSet (see [PVC RO Mount Auto-Remediation](../storage/pvc-ro-automation.md)) will auto-heal within ~4 min if a RO mount happens. If the same PVC RO's twice, cordon the node and manually reschedule.

**2026-07-30 upgrade result:** zero RO cascades — the biggest anticipated risk didn't fire.

### Chaos-mesh Wednesday fires

`pod-kill-prometheus`, `network-delay-loki`, `cpu-stress-unipoller` all fire Wed 09:00-11:00 UTC. **Do NOT run kubeadm upgrades on Wednesday.** Chaos-mesh Schedule CRD (v2.8.x) has no `spec.suspend` field, so to disable Schedules you have to comment them out of the kustomization or edit the cron. For short (&lt;24h) upgrade windows on other days, the day-of-week gap is usually sufficient.

### Gatekeeper PDB drain wait

Gatekeeper controller-manager has 2 replicas with `PodDisruptionBudget: minAvailable: 1`. The chart now sets a **required** pod anti-affinity on `kubernetes.io/hostname`, so the two replicas cannot share a node and a single drain always has one replica to spare (as of 2026-12-19 they run on node02 and node04). If a drain still waits on the PDB, the replacement pod is not Ready yet; give it time rather than forcing the eviction.

### Kernel updates surface during kubelet install

`apt-get install kubelet` prints "Newer kernel available (X vs Y). Restarting the system to load the new kernel will not be handled automatically." This is a `needrestart` heuristic — the kernel update is NOT applied by the k8s upgrade; it's a separate coordinated reboot task (homelab `runbooks/weekend-ubuntu-kernel-reboot.md`). As of 2026-12-19 all five nodes run `6.8.0-1068-raspi`.

### Re-copy the admin kubeconfig after each upgrade

`kubeadm upgrade apply` renews the control plane's certificates, including `/etc/kubernetes/admin.conf`, but not copies of it elsewhere. A workstation kubeconfig copied a year earlier keeps the old client certificate and expires on its own date, raising `KubeClientCertificateExpiration`. That happened on 2026-12-19, three days before the copy expired. After each upgrade, copy `admin.conf` from the control plane again and keep it mode 600.

## Static-pod manifest locations

kubeadm-managed static pods on the control plane:

```
/etc/kubernetes/manifests/
├── etcd.yaml
├── kube-apiserver.yaml
├── kube-controller-manager.yaml
└── kube-scheduler.yaml
```

Modifying these directly is possible but strongly discouraged — `kubeadm upgrade apply` will overwrite them. Configuration lives in the `kubeadm-config` and `kubelet-config` ConfigMaps in `kube-system`.

## kubeadm ConfigMap

```bash
kubectl -n kube-system get cm kubeadm-config -o yaml
kubectl -n kube-system get cm kubelet-config -o yaml
```

These are the source of truth for the next `kubeadm upgrade apply`. Certificate validity, DNS domain, pod CIDR, and other cluster-wide settings live here.

## Related pages

- [Kubernetes Installation](./installation.md) — initial kubeadm bootstrap
- [Cluster Maintenance](./cluster-maintenance.md) — shutdown/startup + NAS iSCSI safety
- [Hardware](../getting-started/hardware.md) — per-node breakdown
- [PVC RO Mount Auto-Remediation](../storage/pvc-ro-automation.md) — biggest upgrade-time risk

---

**Last Updated:** 2026-12-19
