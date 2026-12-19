---
sidebar_position: 24
title: "Kafka (Strimzi)"
description: "Apache Kafka cluster managed by the Strimzi operator"
---

# Kafka (Strimzi)

Apache Kafka message broker deployed on Kubernetes via the Strimzi operator, used as the streaming backbone for the Flink demo pipeline.

## Overview

| Property | Value |
|----------|-------|
| **Namespace** | `kafka` |
| **Operator namespace** | `strimzi-system` |
| **Kafka version** | 4.3.2 (KRaft mode, no ZooKeeper; metadata version `4.3-IV0`); image `quay.io/strimzi/kafka:1.4.0-kafka-4.3.2` (since 2026-12-19, homelab PRs #1333 and #1335) |
| **Storage** | `ephemeral` (KafkaNodePool `combined`): topics are emptied whenever the broker pod restarts, including on every version roll |
| **Strimzi chart** | 1.4.0 (2026-12-19; operator image `quay.io/strimzi/operator:1.4.0`) |
| **Java** | Red Hat OpenJDK **25.0.5.1** (2026-11-17) in the 4.3.2 broker image (the 4.2.2 broker ran 21.0.13.1); 25.0.5.1 in the operator and entity operator too |
| **ArgoCD App** | `kafka` (project: `infrastructure`) |
| **Istio Mesh** | Enabled (Ambient mode) |

## Architecture

Strimzi manages the full Kafka lifecycle via Kubernetes CRDs. This cluster runs in **KRaft mode** (Kafka Raft metadata), eliminating the ZooKeeper dependency introduced in older Kafka versions.

```
strimzi-system/
  strimzi-cluster-operator  → watches Kafka, KafkaTopic, KafkaUser CRDs
kafka/
  kafka-cluster-combined-0  → KRaft combined (broker + controller) node
  kafka-cluster-entity-operator → topic-operator only
```

The `combined` node type runs broker and controller roles in a single pod — appropriate for a single-node homelab cluster.

## Configuration

**Manifests location:** `manifests/base/kafka/`

Key Kafka CR settings:

```yaml
apiVersion: kafka.strimzi.io/v1beta2
kind: Kafka
metadata:
  name: kafka-cluster
  namespace: kafka
spec:
  kafka:
    version: 4.3.2
    replicas: 1
    listeners:
      - name: plain
        port: 9092
        type: internal
        tls: false
    config:
      offsets.topic.replication.factor: 1
      transaction.state.log.replication.factor: 1
      transaction.state.log.min.isr: 1
      default.replication.factor: 1
      min.insync.replicas: 1
  entityOperator:
    topicOperator: {}
    # userOperator omitted — ARM64 JVM takes ~35s to init, liveness probe kills it
    # at ~30s (initialDelaySeconds=10, failureThreshold=3). Not needed for demo.
```

## Topics

The demo pipeline uses one topic, created via a `KafkaTopic` CR:

```yaml
apiVersion: kafka.strimzi.io/v1beta2
kind: KafkaTopic
metadata:
  name: flink-events
  namespace: kafka
  labels:
    strimzi.io/cluster: kafka-cluster
spec:
  partitions: 1
  replicas: 1
```

## Connecting to Kafka

### Bootstrap address (in-cluster)

```
kafka-cluster-kafka-bootstrap.kafka.svc.cluster.local:9092
```

### Inspect topics

```bash
# List topics
kubectl exec -n kafka kafka-cluster-combined-0 -- \
  bin/kafka-topics.sh --bootstrap-server localhost:9092 --list

# Describe a topic
kubectl exec -n kafka kafka-cluster-combined-0 -- \
  bin/kafka-topics.sh --bootstrap-server localhost:9092 \
  --describe --topic flink-events

# Consume from beginning
kubectl exec -n kafka kafka-cluster-combined-0 -- \
  bin/kafka-console-consumer.sh --bootstrap-server localhost:9092 \
  --topic flink-events --from-beginning --max-messages 5
```

### Check consumer group lag

```bash
kubectl exec -n kafka kafka-cluster-combined-0 -- \
  bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 \
  --describe --all-groups
```

## Network Policy

Four port ranges need to be open between namespaces:

| Port | Protocol | Purpose |
|------|----------|---------|
| 9092 | PLAINTEXT | Client connections |
| 9091 | REPLICATION | Internal Strimzi AdminClient (entity-operator → broker) |
| 9090 | CONTROLPLANE | KRaft controller discovery (`CONTROLPLANE-9090://...` metadata) |
| 15008 | HBONE | Istio Ambient mesh tunnel (bare egress, no `to` selector) |

:::note KRaft CONTROLPLANE port
Strimzi's AdminClient calls `describeMetadataQuorum` which connects to the bootstrap port (9092), discovers the KRaft controller endpoint (`CONTROLPLANE-9090://...`) from the metadata response, then opens a second connection to port 9090. Both ports must be open from `strimzi-system` → `kafka`.
:::

## Troubleshooting

### Cluster not READY

```bash
# Check Kafka CR status
kubectl get kafka -n kafka kafka-cluster -o jsonpath='{.status.conditions}' | jq .

# Check operator logs
kubectl logs -n strimzi-system -l name=strimzi-cluster-operator --tail=50
```

### entity-operator crashing

```bash
kubectl logs -n kafka -l app.kubernetes.io/name=entity-operator -c topic-operator --tail=50
```

The user-operator is intentionally omitted — on ARM64, the JVM startup takes ~35 seconds but the liveness probe kills the container at ~30 seconds (`initialDelaySeconds=10`, `failureThreshold=3`, `periodSeconds=10`). There is no `startupProbe` field available in `spec.entityOperator.template.userOperatorContainer` in Strimzi 1.0.0.

### Topic not appearing

```bash
kubectl get kafkatopic -n kafka
kubectl describe kafkatopic flink-events -n kafka
```

The topic-operator watches for `KafkaTopic` CRDs with label `strimzi.io/cluster: kafka-cluster`. Without that label, the topic is ignored.

## Gotchas

- **Strimzi 1.x requires Kafka 4.x**: Earlier versions (3.x) are not supported. KRaft mode is mandatory.
- **entity-operator bootstrap uses port 9091**: The internal `REPLICATION` listener, not port 9092. NetworkPolicies from `strimzi-system` must allow egress to `kafka` on 9091 in addition to 9092.
- **KRaft CONTROLPLANE port 9090**: The `describeMetadataQuorum` call follows the controller endpoint from Kafka metadata. This second connection goes to port 9090 — must be open from `strimzi-system` → `kafka`.
- **user-operator liveness probe kills ARM64 JVM**: JVM on ARM64 needs ~35s to start; probe fires at 30s. Remove `userOperator` from `entityOperator` unless KafkaUser CRDs are actually needed.
- **Renovate does not track `spec.kafka.version`.** It bumps the Strimzi chart but not the Kafka version in the `Kafka` CR, so Kafka patch releases have to be checked by hand: the supported versions are in the operator's `STRIMZI_KAFKA_IMAGES` env (`kubectl get deploy strimzi-cluster-operator -n strimzi-system -o yaml`). Strimzi 1.3.1 supports 4.2.0–4.2.2 and 4.3.0–4.3.2; the cluster was on 4.2.1 until 2026-11-21, when 4.2.2 also brought a newer Java (21.0.13.1) in the broker image.
- **Strimzi minor bumps drop Kafka versions.** Discovered 2026-07-16: strimzi-kafka-operator chart 1.0.x → 1.1.0 removed Kafka 4.1.x from the supported set. Our `Kafka` CR was pinned at `spec.kafka.version: 4.1.2` → operator refused to reconcile → app went Degraded within minutes of the chart upgrade. Fix: bump the Kafka CR alongside the operator (`spec.kafka.version: 4.2.1` picked; supported in 1.1.0 are 4.2.0/4.2.1/4.3.0). Before ANY strimzi chart-minor bump: check the operator's release notes for `Supported Kafka versions` and bump the CR alongside if needed. Single-broker KRaft cluster upgrades roll cleanly — just a pod restart.

  **2026-12-19, again:** Strimzi 1.4.0 dropped Kafka 4.2.x while the broker ran 4.2.2. The fix was to move Kafka first: 4.2.2 → 4.3.2 on Strimzi 1.3.1 (which supports both), then the chart to 1.4.0, which rolled the broker once more onto `1.4.0-kafka-4.3.2`. Moving the metadata version from `4.2-IV1` to `4.3-IV0` is one-way: Kafka cannot be downgraded to 4.2 afterwards. With ephemeral storage each roll empties the topics; `flink-events` is recreated by its `KafkaTopic` and the Flink jobs resume.

  **Read the full support matrix, not a snippet.** On 2026-09-07 the 1.1.0 → 1.2.0 bump was nearly rejected on this gotcha, based on an `STRIMZI_KAFKA_IMAGES` env dump that showed only its first line (`4.2.0=...`). The complete list showed 1.1.0 supports 4.2.0/4.2.1/4.3.0 and **1.2.0 supports those plus 4.3.1** — it adds a version and drops nothing. Extract the whole list before concluding:

  ```bash
  helm template s strimzi/strimzi-kafka-operator --version <ver> \
    | grep -oE "[0-9]+\.[0-9]+\.[0-9]+=quay\.io/strimzi/kafka" | sed 's/=.*//' | sort -u
  ```

- **Chart 1.2.0 causes permanent ArgoCD drift on the `kafkas` CRD.** The chart renders an empty `properties: {}` at `.spec.versions[0].schema.openAPIV3Schema.properties.status.properties.clusterSecurity.properties`, and the apiserver **strips empty `properties` maps** when persisting a CRD schema. Desired and live can therefore never converge — the app sits `OutOfSync` forever and selfHeal retries indefinitely. (This is unlike ordinary chart-label drift, which selfHeal clears in 30-60s.) Fix with a tightly-scoped `ignoreDifferences`:

  ```yaml
  ignoreDifferences:
    - group: apiextensions.k8s.io
      kind: CustomResourceDefinition
      name: kafkas.kafka.strimzi.io
      jqPathExpressions:
        - '.spec.versions[].schema.openAPIV3Schema.properties.status.properties.clusterSecurity.properties'
  ```

  Scope it to the one CRD and the one node — ignoring the whole schema would mask real changes.

## References

- [Strimzi Documentation](https://strimzi.io/docs/)
- [Kafka KRaft Mode](https://kafka.apache.org/documentation/#kraft)

---

**Last Updated:** 2026-12-19
