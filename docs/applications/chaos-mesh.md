---
title: "Chaos Mesh"
description: "CNCF chaos engineering platform for controlled failure injection on ARM64"
---

# Chaos Mesh

Chaos Mesh is a CNCF incubating chaos engineering platform that enables controlled failure injection to test cluster resilience. It was selected over Litmus due to its official ARM64 multi-arch support.

## Overview

| Property | Value |
|----------|-------|
| **Namespace** | `chaos-mesh` |
| **Chart** | `chaos-mesh/chaos-mesh` v2.8.10 (as of 2026-12-19, verified against the cluster; images v2.8.10, still from ghcr.io). 2.8.10 narrowed the chart's RBAC from `*` to explicit verbs |
| **ArgoCD App** | `chaos-mesh` (project: `infrastructure`, wave: `-3`) |
| **Architecture** | ARM64 (`ghcr.io/chaos-mesh/*` images, set explicitly with `images.registry: ghcr.io`) |
| **Dashboard** | Port-forward only (no external ingress) |

## Purpose

Chaos Mesh provides controlled failure injection for:

- **Pod kill** — Randomly terminate pods to verify restart behaviour
- **Network chaos** — Inject latency, packet loss, or partition namespaces
- **Time chaos** — Skew system clock for time-sensitive workloads
- **Stress testing** — CPU and memory stress on specific pods

## Why Chaos Mesh (not Litmus)

Litmus has no official ARM64 container images and cannot run on the Raspberry Pi 5 cluster. Chaos Mesh provides official multi-arch images via `ghcr.io/chaos-mesh/*` with `linux/arm64` support.

:::warning Chart 2.8.9 changed the default image registry
From 2.8.9 the chart defaults `images.registry` to `cr.chaos-mesh.dev` (a proxy of ghcr.io). Gatekeeper's `allowed-repos` rejects it, so after the 2.8.9 sync on 2026-11-28 no new chaos-mesh pod could be created: the app sat at Synced/Progressing, one chaos-daemon and the dns-server stayed down, and the only trace was `FailedCreate` events. Our values now set `images.registry: ghcr.io` (homelab #1272), the same images, arm64 included.
:::

## Architecture

```
chaos-controller-manager (Deployment)
   │
   ├── Webhook server (port 10250) — mutates Chaos CR objects
   ├── Controller loops — reconciles Schedule, Workflow, Experiment CRs
   └── chaos-daemon (DaemonSet) — executes chaos actions on each node
            │
            └── Uses Linux kernel features (eBPF, cgroups, tc, nsenter)
                 to inject failures at the OS level
```

## Deployment Notes

### Webhook Port

The chaos-controller-manager mutation webhook listens on container port **10250** (not 443). The Service exposes 443 and forwards to 10250 internally.

:::warning Bare port rule required for NetworkPolicy
The API server (hostNetwork on control-plane) reaches the webhook across nodes. Until 2026-11-06, when Calico ran IPIP `Always`, that traffic was sourced from the tunnel address, so `ipBlock` rules matching the control-plane CIDR failed for cross-node traffic. With `IPIPCrossSubnet` it now arrives from the node IP. Keep the bare port rule (no `from` selector) for port 10250 anyway: it works in both modes.
:::

### Mutation Webhook Behaviours

The Chaos Mesh mutation webhook modifies Chaos CR objects at admission time. Two behaviours affect git manifests:

**`startingDeadlineSeconds: null`** — Added to all Schedule objects. Include this in git YAML or ArgoCD will detect perpetual drift.

**`gracePeriod: 0` is stripped** — For pod-kill Schedules, `gracePeriod: 0` is equivalent to the Kubernetes default and is removed by the webhook. Remove it from git manifests.

### Certificate Secrets

Four Secrets (`chaos-mesh-*-certs`) are auto-populated by the controller with TLS certificates. Add `ignoreDifferences` for `/data` on each to prevent ArgoCD drift:

```yaml
ignoreDifferences:
  - group: ""
    kind: Secret
    name: chaos-mesh-controller-manager-certs
    jsonPointers:
      - /data
  # ... repeat for each chaos-mesh-*-certs secret
```

### Helm `rollme` Annotation

The chart uses `randAlphaNum 5` for a `rollme` pod annotation, generating a new value on every render and causing rolling restarts on every ArgoCD sync. Pin it to a fixed string:

```yaml
controllerManager:
  podAnnotations:
    rollme: "pinned"

chaosDaemon:
  podAnnotations:
    rollme: "pinned"
```

## Gatekeeper Exclusions

The chaos-daemon DaemonSet and helper pods do not carry standard labels. Add `chaos-mesh` to excluded namespaces for these constraints:

- `require-labels`
- `container-limits`
- `require-resource-limits`

## Running Experiments

### Safe Schedule configuration (lessons from a real incident)

Before writing new Schedules, know the four things that will bite you. All four came from actual production incidents documented in the homelab's `.claude/notes/`.

**1. `startingDeadlineSeconds: null` means "catch up ALL missed slots on recovery."** If the chaos-mesh controller is down for a day and comes back up, chaos-mesh will fire every missed cron slot immediately. On 2026-07-12 this cascade-killed Prometheus mid-debugging. Always set an explicit small window:

```yaml
spec:
  startingDeadlineSeconds: 60   # drop missed slots older than 60s
```

**2. `mode: all` on a `nodeSelectors:` scope is self-destructive.** If chaos-mesh's own reconciler pods land on the target node, they get pause-swapped and can't restore the swap → deadlock. The 2026-07-01 `pod-failure-node04 mode: all nodeSelectors: {kubernetes.io/hostname: node04}` incident caused an 11-day chaos-mesh self-lockup (3130 restarts per pod).

Safe pattern: use a positive `namespaces:` allowlist. `expressionSelectors NotIn [chaos-mesh]` looks correct but **silently returns "no pod is selected"** in this cluster (verified 2026-07-13):

```yaml
selector:
  nodeSelectors:
    kubernetes.io/hostname: node04
  namespaces:               # allowlist of user-workload namespaces
    - falco
    - loki
    - unipoller
    - lifeonabike
    - argo-workflows
    - argo-events
mode: all
```

**3. Verify the labelSelector actually matches something.** `cpu-stress-unipoller` had `labelSelectors.app.kubernetes.io/name: unipoller` — but the real pod label is `unifi-poller` (with hyphen). `Selected=False, records=0` on every fire since inception; the StressChaos was a silent no-op for months. `kubectl get pod -l <selector>` before you commit.

**4. NetworkChaos needs chaos-daemon gRPC (port 31767, not 31766).** See [Troubleshooting → `unable to flush ip sets`](#unable-to-flush-ip-sets--chaos-daemon-has-two-ports) below.

### Pod Kill Schedule (example)

```yaml
apiVersion: chaos-mesh.org/v1alpha1
kind: Schedule
metadata:
  name: pod-kill-example
  namespace: chaos-mesh
spec:
  schedule: "0 */6 * * *"  # every 6 hours
  type: PodChaos
  concurrencyPolicy: Forbid
  historyLimit: 5
  startingDeadlineSeconds: 60   # drop backlog on recovery
  podChaos:
    action: pod-kill
    mode: one
    selector:
      namespaces:
        - default
      labelSelectors:
        app.kubernetes.io/name: my-app
```

:::note pod-kill has no recovery phase
`AllRecovered=False` is expected on any pod-kill experiment — there's nothing to un-kill; the workload controller recreates the pod fresh. Monitoring/verification logic must check `AllInjected=True` (not AllRecovered) for pod-kill success. See `scripts/verify-chaos-week.sh` in the homelab repo for the pattern.
:::

### Network Latency

```yaml
apiVersion: chaos-mesh.org/v1alpha1
kind: NetworkChaos
metadata:
  name: network-delay
  namespace: chaos-mesh
spec:
  action: delay
  mode: one
  selector:
    namespaces:
      - default
  delay:
    latency: "100ms"
    jitter: "10ms"
  duration: "5m"
```

### Accessing the Dashboard

The Chaos Mesh dashboard has no external ingress. Use port-forward:

```bash
kubectl port-forward svc/chaos-dashboard -n chaos-mesh 2333:2333
# Open http://localhost:2333
```

## Active schedules — and keeping them off the health-check window

| Schedule | Cron (UTC) | Local | Type | Duration |
|---|---|---|---|---|
| `pod-kill-prometheus` | `0 9 * * 3` | Wed 02:00/03:00 MT | PodChaos `pod-kill` | — |
| `network-delay-loki` | `0 10 * * 3` | Wed 03:00/04:00 MT | NetworkChaos | 5m |
| `cpu-stress-unipoller` | `0 11 * * 3` | Wed 04:00/05:00 MT | StressChaos | 3m |
| `pod-failure-node04` | `0 20 1 * *` | 1st, ~14:00 MT | PodChaos `pod-failure` | 5m |

:::danger `pod-failure-node04` must stay off 12:00Z **and** 13:00Z
It ran at `0 12 1 * *` until 2026-11-01. That is the **same minute** as two
scheduled validators:

```
cluster-healthcheck       CronWorkflow  0 6 * * *    America/Edmonton
velero-backup-validation  CronWorkflow  1st @ 06:00  America/Edmonton
```

The health check fired, saw the deliberately-failed pods, and reported
real-looking failure — **every month it ran**: 2026-09-01, 2026-10-01 and
2026-11-01, all at `12:00:00Z`. Each produced a false `ClusterHealthDegraded`
and a lingering `ArgoWorkflowFailed`.

The noise was not the worst of it. **`velero-backup-validation` runs in
`argo-workflows`, which is inside this experiment's namespace allowlist.** A
chaos-killed verify step and a genuine backup failure are indistinguishable in
the result, so the collision quietly undermined the one monthly DR check the
cluster has.

Moved to `0 20 1 * *` (~14:00 MT) in homelab PR #1106 — clear of the 04:00
restore validator and the whole 06:00 batch, and in waking hours.

**Chaos Mesh `Schedule` has no timezone field; the cron is UTC.** "06:00
America/Edmonton" is `12:00Z` in summer and `13:00Z` in winter, so a schedule
that looks safe in November silently collides again in March. Avoid both.
:::

**Residual, accepted:** `publish-divergence-check` is a CronJob on a 30-minute
cadence in `argo-workflows`, so a 5-minute experiment still has roughly a 1-in-6
chance of catching one and raising `KubeJobFailed`. Narrowing the namespace
allowlist would fix that but would also stop testing the CI/CD path, which is
deliberate coverage.

## Resource Usage

| Component | CPU Request | CPU Limit | Memory Request | Memory Limit |
|-----------|-------------|-----------|----------------|--------------|
| controller-manager | 25m | 500m | 256Mi | 1Gi |
| chaos-daemon (per node) | 25m | 500m | 256Mi | 1Gi |
| chaos-dashboard | 25m | 200m | 64Mi | 256Mi |

## Troubleshooting

### Experiment stuck in "Running"

Check controller-manager logs for reconciliation errors:

```bash
kubectl logs -n chaos-mesh deployment/chaos-controller-manager --tail=50
```

Use the homelab's `scripts/verify-chaos-week.sh` for a per-schedule verdict (✅/⚠️/❌/⏭️) plus global cluster health signals.

### `unable to flush ip sets` — chaos-daemon has TWO ports

The `chaos-daemon` DaemonSet listens on **two** TCP ports:

| Port | Purpose |
|---|---|
| **31766** | HTTP metrics endpoint (Prometheus scrape) |
| **31767** | gRPC endpoint — **what controller-manager calls for injection** |

NetworkPolicy scoping chaos-mesh must allow BOTH ports on the intra-namespace ingress + egress rules. Allowing only 31766 lets HTTP metrics scrape succeed but silently breaks NetworkChaos and mode≠kill PodChaos with `unable to flush ip sets for pod <name>` errors. Discovered 2026-07-15 after Wednesday's chaos audit; the off-by-one had been in place since day one.

```yaml
# NetworkPolicy — intra-namespace allow
- from:
    - podSelector: {}
  ports:
    - protocol: TCP
      port: 31766   # HTTP metrics
    - protocol: TCP
      port: 31767   # gRPC injection (REQUIRED)
```

### mTLS certificate errors after chart upgrade

If controller-manager logs show:

```
tls: failed to verify certificate: x509: certificate signed by unknown authority "chaos-mesh-ca"
```

The chaos-daemon pods have stale certs from before a chart upgrade regenerated the CA. The chart generates a new CA in the cert Secrets (`chaos-mesh-daemon-certs`, `chaos-mesh-daemon-client-certs`, `chaos-mesh-webhook-certs`, `chaos-mesh-chaosd-client-certs`) on every render and does NOT restart chaos-daemon pods.

**Prevented since 2026-11:** the Application ignores those Secrets' `/data` and syncs with `RespectIgnoreDifferences=true`, so a sync keeps the live CA. That is how the 2026-11-18 run broke (a sync rewrote the secrets, the controller later restarted with the new CA). After an upgrade, check by hashing `ca.crt` in the cert Secrets before and after the sync; on 2026-12-19 (2.8.10) the hashes were unchanged. If it happens anyway:

```bash
kubectl rollout restart daemonset -n chaos-mesh chaos-daemon
```

### Experiment shows `Selected: False, records: 0`

The selector matched no pods. Common causes:

- Label typo — verify with `kubectl get pod -n <ns> -l <selector>` before scheduling
- `expressionSelectors NotIn` combined with `nodeSelectors` returns "no pod is selected" (silent chaos-mesh implementation quirk). Use positive `namespaces:` allowlist instead.

### `Schedule.status.lastScheduleTime` is empty (but experiments fired)

Known issue in chaos-mesh 2.8.3 on this cluster — the Schedule controller never populates this status field, even when it's actively firing experiments. Tools that key off it (like an older `verify-chaos-week.sh`) will show "never fired." Use child experiment `creationTimestamp` (via ownerReferences or name prefix) instead.

### Webhook rejected (cert not ready)

The four cert Secrets are populated on first startup. If a webhook call arrives before certs are ready, it will be rejected. Wait for the controller to fully initialize:

```bash
kubectl get secret -n chaos-mesh | grep certs
kubectl wait pod -n chaos-mesh -l app.kubernetes.io/component=controller-manager --for=condition=Ready
```

### Targets CrashLooping with `exec /pause: exec format error`

**This is a `pod-failure` experiment working as designed, not a fault.** Diagnose
it as chaos before diagnosing it as anything else.

`pod-failure` works by swapping the target container's image for a pause image,
and the one Chaos Mesh uses — `gcr.io/google-containers/pause:latest` — is
**`linux/amd64` only**. On this ARM64 cluster the targets therefore do not pause
cleanly; they CrashLoopBackOff with:

```
exec /pause: exec format error
```

exiting 255 with `startedAt == finishedAt`. The effect on the workload is the
same (it is down, which is the point), but the *appearance* is a crash rather
than a pause.

The signature to recognise:

- several **unrelated** workloads failing at once
- all on **one node**
- instant exit, identical message
- **self-recovering** after the experiment's `duration`

```bash
# Confirm before chasing anything else — this names the exact pods
kubectl get podchaos -n chaos-mesh
kubectl get podchaos -n chaos-mesh <name> \
  -o jsonpath='{.status.experiment.containerRecords[*].id}{"\n"}'
```

:::note Pods with an explicit `command` fail differently
A target whose spec sets `command: [/bin/sh, ...]` fails with
`runc create failed: ... exec: "/bin/sh": stat /bin/sh: no such file or directory`
instead, because the pause image has no shell. Same injection, different
message — on 2026-11-01 this made one CronJob look like a separate problem for a
while.
:::

On 2026-11-01 this cost an hour of chasing containerd (never restarted), disk
and inode exhaustion (53% and 10% — both fine) before the pods' own logs
settled it. Check `podchaos` first.

### chaos-mesh pods running `pause:latest` (self-lockup)

If `kubectl get pod -n chaos-mesh -o wide` shows pods with image `gcr.io/google-containers/pause:latest` — chaos-mesh has pause-swapped its own components (usually via a PodChaos with `mode: all` on a node scope). Recovery:

```bash
# 1. Force-delete the affected pods; Deployment/DaemonSet controllers recreate with correct image
kubectl delete pod -n chaos-mesh <affected-pods> --grace-period=0 --force

# 2. Clean up the stuck parent experiment
kubectl delete <kind>.chaos-mesh.org -n chaos-mesh <name> --grace-period=30 --wait=false
kubectl patch <kind>.chaos-mesh.org -n chaos-mesh <name> --type=merge -p '{"metadata":{"finalizers":null}}'

# 3. Fix the Schedule (add safe namespaces allowlist per "Safe Schedule Configuration" above)
```

### NetworkChaos not applying

chaos-daemon must be running on the target node. Verify:

```bash
kubectl get pods -n chaos-mesh -l app.kubernetes.io/component=chaos-daemon -o wide
```

## References

- [Chaos Mesh Documentation](https://chaos-mesh.org/docs/)
- [Chaos Mesh GitHub](https://github.com/chaos-mesh/chaos-mesh)
- [CNCF Project Page](https://www.cncf.io/projects/chaosmesh/)

---

**Last Updated:** 2026-12-19
