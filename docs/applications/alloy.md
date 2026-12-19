---
title: "Grafana Alloy"
description: "Grafana Alloy: the DaemonSet that ships pod logs to Loki and OTLP traces to Tempo"
---

# Grafana Alloy

Alloy is the cluster's telemetry collector. One pod per node (including the control
plane) does two jobs:

- **Logs:** tails every running pod's container logs through the Kubernetes API and
  pushes them to [Loki](./loki.md).
- **Traces:** receives OTLP on 4317 (gRPC) and 4318 (HTTP) and forwards it to
  [Tempo](./tempo.md).

It replaced Promtail on 2026-03-01, when Promtail reached end of life.

## Deployment

| Item | Value |
|---|---|
| **ArgoCD Application** | `alloy` (sync-wave `-11`, namespace `loki`) |
| **Helm chart** | `grafana/alloy` **1.17.0** |
| **Image** | `grafana/alloy:v1.23.0` (as of 2026-12-19) |
| **Kind** | DaemonSet, 5/5 ready, tolerates the control-plane taint |
| **Resources** | 50m/128Mi request, 200m/512Mi limit |
| **Config** | `manifests/base/alloy/values.yaml` (`alloy.configMap.content`) |
| **Metrics** | ServiceMonitor enabled; alerts in `log-pipeline-alerts` |

## Pipeline

```text
discovery.kubernetes "pods"            all pods
  → discovery.relabel "pods"           keep Running; add namespace, pod, container, node;
                                       labelmap only app/k8s-app/app.kubernetes.io/* labels
  → loki.source.kubernetes "pods"      tail via the API (not /var/log)
  → loki.process "pods"                stage.cri, then drop entries older than 696h
  → loki.write "default"               http://loki.loki.svc.cluster.local:3100/loki/api/v1/push

otelcol.receiver.otlp "default"        0.0.0.0:4317 (gRPC), 0.0.0.0:4318 (HTTP)
  → otelcol.exporter.otlp "tempo"      tempo.tempo.svc.cluster.local:4317
```

The label set, the selective `labelmap` that keeps streams under Loki's 15-label limit,
and LogQL examples are on the [Loki page](./loki.md).

## Design choices worth knowing

### The 696h drop stage

Loki rejects entries older than `reject_old_samples_max_age: 720h`, and it rejects the
**whole batch**, so fresh lines batched with one stale line are lost too. Alloy re-reads a
container's log from the start when a tailer restarts, and containers that log rarely
still hold month-old lines. On 2026-10-07 that cost 4,591 entries in 24 hours.
`stage.drop { older_than = "696h" }` (29 days, a day under Loki's window) removes them
first. **If Loki's `retention_period` changes, change this too.**

### Positions on the node (hostPath)

Alloy's storage path, where it records how far it has read each stream, is
`/var/lib/alloy/data` on a `hostPath` volume (`/var/lib/alloy`, `DirectoryOrCreate`).
Before 2026-12-16 it was in the pod's `emptyDir`, so every Alloy restart forgot its
positions and re-sent each container's whole log, a burst of duplicates and
too-old rejections (homelab #1321). A restarted pod now resumes where it stopped.

### Reads the Kubernetes API, not host files

`loki.source.kubernetes` streams logs through the API server, so Alloy needs no access to
`/var/log/pods` and runs without host log mounts. The cost is API-server load proportional
to the number of pods; at about 150 pods this has not shown up in API latency (see
[Performance Baseline](../operations/performance-baseline.md)).

## Troubleshooting

```bash
# Pods and recent errors
kubectl get pods -n loki -l app.kubernetes.io/name=alloy -o wide
kubectl logs -n loki ds/alloy -c alloy --since=1h | grep -i -E "error|429|400"

# Entries dropped by the age stage, and push failures to Loki
# (Prometheus)
sum by (reason) (rate(loki_process_dropped_lines_total[1h]))
sum(rate(loki_write_dropped_entries_total[1h]))
```

`log-pipeline-alerts` fires `AlloyLokiWriteFailures` and `AlloyLokiPipelineDown` when the
push path breaks; see [Monitoring Overview](../monitoring/overview.md#custom-prometheusrule-alerts).

## Related Documentation

- [Loki](./loki.md): storage, retention, labels, LogQL
- [Tempo](./tempo.md): the trace backend
- [Monitoring Overview](../monitoring/overview.md)

---

**Last Updated:** 2026-12-19
