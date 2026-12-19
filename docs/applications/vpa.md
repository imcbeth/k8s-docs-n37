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
| `argocd/argocd-application-controller` | application-controller | 126m / **1850Mi** | 100m/1Gi, limit 2Gi |
| `argocd/argocd-repo-server` | repo-server | 35m / 309Mi | 25m/256Mi, limit 1Gi |
| `default/grafana` | grafana | 35m / 488Mi | 50m/256Mi, limit 768Mi |
| | grafana-sc-dashboard | 23m / 121Mi | 10m/128Mi, limit 256Mi |
| | grafana-sc-datasources | 11m / 105Mi | 10m/128Mi, limit 256Mi |
| `falco/falco` | falco | 50m / 128Mi | 50m/128Mi, limit 512Mi |
| | falcoctl-artifact-follow | 11m / 50Mi | 10m/32Mi, limit 64Mi |
| `loki/loki` | loki | 203m / 729Mi | 200m/512Mi, limit 768Mi |
| | loki-sc-rules | 11m / 105Mi | 10m/128Mi, limit 256Mi |
| `velero/velero` | velero | 25m / 194Mi | 100m/128Mi, limit 256Mi |
| `default/prometheus` | — | **none** (see below) | 100m/1536Mi, limit 2Gi |

Worth acting on: the ArgoCD application controller's target sits at 90% of its 2Gi limit,
and Loki's target is within 40Mi of its 768Mi limit. Both run close to their limits most
of the time.

Read them with:

```bash
kubectl get vpa -A
kubectl describe vpa -n argocd argocd-application-controller
```

`kubectl get vpa` prints memory in bytes (for example `1939879381`); divide by 1048576 for Mi.

## Known issue: the Prometheus VPA never recommends

`default/prometheus` targets the StatefulSet `prometheus-kube-prometheus-stack-prometheus`.
That StatefulSet is owned by the Prometheus operator's `Prometheus` resource, and VPA
refuses a target that has a parent controller:

```text
ConfigUnsupported=True  The target apps/v1.StatefulSet/prometheus-kube-prometheus-stack-prometheus
                        has a parent controller but it should point to a topmost well-known or
                        scalable controller
RecommendationProvided=False  NoPodsMatched
```

So the object has produced nothing since it was created. Fixing it means pointing
`targetRef` at the topmost owner (the `Prometheus` custom resource, which needs a scale
subresource) or deleting the object. That is a homelab change, not done yet. Size Prometheus
from its own metrics in the meantime (see [Capacity Planning](../operations/capacity-planning.md)).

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
