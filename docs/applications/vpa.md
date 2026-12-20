---
title: "Vertical Pod Autoscaler"
description: "VPA in recommendation-only mode: what it watches, its current recommendations, and how to read them"
---

# Vertical Pod Autoscaler (VPA)

VPA watches actual CPU and memory use and recommends requests for a workload. Here it
runs in **recommendation-only mode**: it never evicts or resizes a pod. Its numbers are
an input when tuning `resources:` in the homelab values files, nothing more.

## Deployment

| Item | Value |
|---|---|
| **ArgoCD Application** | `vpa` (sync-wave `-4`, project `infrastructure`) |
| **Helm chart** | `fairwinds-stable/vpa` **5.2.2** |
| **Running component** | `vpa-recommender` **1.7.1** in `kube-system` (25m/128Mi request, 200m/512Mi limit) |
| **Updater** | disabled |
| **Admission controller** | disabled (it is only needed for `updateMode: Auto` or `Initial`) |
| **Config** | `manifests/base/vpa/values.yaml`, VPA objects in `manifests/base/vpa/vpa-objects.yaml` |

The recommender runs with `--pod-recommendation-min-cpu-millicores=15` and
`--pod-recommendation-min-memory-mb=100`, so no recommendation goes below 15m / 100 MB.

## What it watches

Seven `VerticalPodAutoscaler` objects, all `updateMode: "Off"`. Recommendations as of
2026-12-19 (the `target` value, after about 9 months of data), next to the current request:

| VPA | Container | Target CPU / memory | Current request / limit |
|---|---|---|---|
| `argocd/argocd-application-controller` | application-controller | 126m / **1850Mi** | 100m/1536Mi, limit 2Gi |
| `argocd/argocd-repo-server` | repo-server | 35m / 309Mi | 25m/256Mi, limit 1Gi |
| `default/grafana` | grafana | 35m / 488Mi | 50m/256Mi, limit 768Mi |
| | grafana-sc-dashboard | 23m / 121Mi | 10m/128Mi, limit 256Mi |
| | grafana-sc-datasources | 11m / 105Mi | 10m/128Mi, limit 256Mi |
| `falco/falco` | falco | 50m / 128Mi | 50m/128Mi, limit 512Mi |
| | falcoctl-artifact-follow | 11m / 50Mi | 10m/32Mi, limit 64Mi |
| `loki/loki` | loki | 203m / 729Mi | 200m/768Mi, limit 1Gi |
| | loki-sc-rules | 11m / 105Mi | 10m/128Mi, limit 256Mi |
| `velero/velero` | velero | 25m / 194Mi | 100m/128Mi, limit 256Mi |
| `default/prometheus` | prometheus | 143m / 2554Mi on 12-20 (inflated by page cache, see below) | 100m/1536Mi, limit 3Gi |
| | config-reloader | 11m / 50Mi | chart default |

Acted on 2026-12-19 (homelab #1344): the ArgoCD application controller's request went
1Gi → 1536Mi (30-day peak 1624Mi; its 2Gi limit is a choice, since `argocd` is outside Gatekeeper's `container-limits`), and Loki
went 512Mi/768Mi → 768Mi/1Gi (30-day peak 684Mi, 89% of the old limit).

Prometheus was a false alarm. Its working set peaked at 2040Mi against a 2Gi limit, so the
limit went to 3Gi (#1346, #1347). Within 20 hours the working set reached 2843Mi while RSS
stayed near 1.2Gi: the working set is mostly TSDB page cache, which fills any limit. The
request went back to 1536Mi (#1351); the 3Gi limit stays as cache headroom. Details on the
[kube-prometheus-stack page](./kube-prometheus-stack.md).

:::warning VPA memory targets include page cache
VPA recommends memory from the working set. For workloads that read files heavily
(Prometheus, Loki), check `container_memory_rss` before acting on a memory target.
The ArgoCD controller and Loki were checked this way on 2026-12-20: RSS 1599Mi vs a
1624Mi working set, and 604Mi vs 684Mi, so those changes stand.
:::

Read them with:

```bash
kubectl get vpa -A
kubectl describe vpa -n argocd argocd-application-controller
```

`kubectl get vpa` prints memory in bytes (for example `1939879381`); divide by 1048576 for Mi.

## Fixed: the Prometheus VPA never recommended (until 2026-12-19)

`default/prometheus` used to target the StatefulSet `prometheus-kube-prometheus-stack-prometheus`.
The Prometheus operator owns that StatefulSet through its `Prometheus` resource, and VPA
refuses a target that has a parent controller:

```text
ConfigUnsupported=True  The target apps/v1.StatefulSet/prometheus-kube-prometheus-stack-prometheus
                        has a parent controller but it should point to a topmost well-known or
                        scalable controller
```

So it produced nothing from March to December. Since homelab #1344 it targets the CR:

```yaml
targetRef:
  apiVersion: monitoring.coreos.com/v1
  kind: Prometheus
  name: kube-prometheus-stack-prometheus
```

That works because the `Prometheus` CRD has a scale subresource (`.spec.shards`, with
`.status.selector` as the label selector), and the recommender's `vpa-target-reader` role
already allows `get` on `*/scale`. A recommendation appeared within minutes.

**The same rule applies to any operator-managed workload:** point VPA at the topmost owner
that exposes a scale subresource. Checked 2026-12-19: Strimzi's `KafkaNodePool` has one (`Kafka` does not), and `FlinkDeployment` has one, but its selector covers the TaskManagers only.

## Why not `Auto`?

- **iSCSI volumes.** Loki and Prometheus hold single-attach iSCSI PVCs. An eviction can
  reschedule the pod onto a node where the old VolumeAttachment is still held, the
  mismatch seen in 2026-03 (see [iSCSI Troubleshooting](../storage/iscsi-troubleshooting.md)).
- **Gatekeeper.** Every container needs a memory limit of 2Gi or less. A VPA that raised
  limits proportionally could produce pods that admission then rejects.
- **Helm owns the values.** Argo CD would revert any live resize on its next sync.

The values files in the homelab repo are the place to change resources; VPA says what
to change them to.

## Related Documentation

- [Capacity Planning](../operations/capacity-planning.md)
- [Metrics Server](./metrics-server.md)
- [Resource Quotas](../security/resource-quotas.md)

---

**Last Updated:** 2026-12-19
