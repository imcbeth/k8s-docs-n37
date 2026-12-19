---
title: "Calico (Tigera Operator)"
description: "The cluster CNI: Calico managed by the Tigera operator, its configuration, and the checks that catch a split IPAM"
---

# Calico (Tigera Operator)

Calico is the cluster's CNI: pod addressing, routing between nodes, and enforcement of
both Kubernetes NetworkPolicies and Calico's own policies. Since 2026-01-30 it is managed
by the **Tigera operator** rather than applied as a flat manifest.

## Versions and layout

| Item | Value |
|---|---|
| **Calico** | **v3.33.1** (`Installation default`, variant `Calico`) |
| **Operator** | `tigera/operator` **v1.44.1**, namespace `tigera-operator` (100m/128Mi request, 500m/256Mi limit) |
| **ArgoCD Application** | `tigera-operator`, sync-wave **-100** (first; nothing schedules without a CNI) |
| **Source** | `manifests/base/tigera-operator/`: kustomize of the upstream `tigera-operator.yaml` for v3.33.1 plus `installation.yaml` and `apiserver.yaml` |
| **Workloads** (`calico-system`) | `calico-node` DaemonSet ×5, `csi-node-driver` DaemonSet ×5, `calico-typha` ×3, `calico-kube-controllers` ×1, `calico-apiserver` ×1 |

To bootstrap a fresh cluster before Argo CD exists, apply the same kustomization:
`kubectl create -k manifests/base/tigera-operator` (see [Installation](../kubernetes/installation.md)).

## Network configuration

From the `Installation` resource:

| Setting | Value |
|---|---|
| IP pool | `default-ipv4-ippool`, **192.168.0.0/16**, `blockSize: 26` (64 addresses per node block) |
| Encapsulation | **IPIPCrossSubnet**: native routing between nodes on the same subnet (all five are on 10.0.10.0/24), IP-in-IP only across subnets |
| BGP | Enabled (node-to-node mesh) |
| NAT outgoing | Enabled |
| Node address | `kubernetes: NodeInternalIP` |
| Registry | `docker.io/` |

`natOutgoing` matters for firewalling: traffic from a pod to another node's host IP
arrives with the **sending node's** IP as its source, so ufw rules on the nodes are scoped
to `10.0.10.0/24`, not to the pod CIDR. That is what made hostNetwork scrape targets
look unreachable until 2026-11-15 (see [Troubleshooting: Monitoring](../troubleshooting/monitoring.md#calico-cni-limitation-with-hostnetwork-pods)).

## Policy

- Kubernetes `NetworkPolicy` objects in 28 namespaces: [Network Policies](../security/network-policies.md).
- The operator's own **`calico-system` tier** (Calico 3.33+), which is evaluated before
  `default` and ends in deny, and the one policy we add to it for Prometheus:
  [The operator's calico-system tier](../security/network-policies.md#the-operators-calico-system-tier-calico-333).

## Operating it

### Upgrades

Calico upgrades are a version bump of the manifest URL in `kustomization.yaml`. The
operator rolls `calico-node` one node at a time; Typha's three replicas carry the
datastore watch through the roll. 3.31.7 → 3.33.1 on 2026-11-28 was clean.

### The start-up race (2026-12-05)

The operator picks its Calico API group **once, at start-up**, from API discovery. During
the Kubernetes 1.37.3 upgrade it restarted while kube-apiserver was restarting, saw
`projectcalico.org/v3` but not `crd.projectcalico.org/v1`, and switched Calico to "v3 CRD"
mode: 22 new `*.projectcalico.org` CRDs and `CALICO_API_GROUP` set on calico-node, Typha
and kube-controllers. The next operator instance came back in v1 mode, but pods started
in between were addressed from the empty v3 store. Two pods ended up with the same IP
while every node reported Ready.

Two things now guard against it:

1. **Stop the operator across control-plane restarts** (Argo CD auto-sync off, scale to 0),
   step 6 of the [upgrade procedure](../kubernetes/cluster-configuration.md#tigera-operator-start-up-race).
2. **`scripts/calico-ipam-check.py`** in the homelab repo. It checks that no Calico workload
   sets `CALICO_API_GROUP`, that no `*.projectcalico.org` CRDs exist, that no two pods share
   an IP, and that every pod-network pod's IP is allocated to that same pod in the v1
   IPAM blocks. Exit code 1 on any finding; `--self-test` runs without a cluster (and runs
   in pre-commit). Run it after any control-plane restart or Calico upgrade.

A pod flagged by the script is fixed by deleting it: its replacement is addressed from
the v1 store.

### Health checks

```bash
kubectl get tigerastatus                    # all Available=True
kubectl get pods -n calico-system -o wide
kubectl get ippool default-ipv4-ippool -o yaml
python3 scripts/calico-ipam-check.py        # from the homelab repo
```

Neither `tigerastatus` nor node readiness showed the 2026-12-05 split; only the IPAM
check did.

## Related Documentation

- [Networking Overview](./overview.md)
- [Network Policies](../security/network-policies.md)
- [Cluster Configuration: upgrades](../kubernetes/cluster-configuration.md)

---

**Last Updated:** 2026-12-19
