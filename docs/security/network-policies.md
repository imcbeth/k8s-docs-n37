---
title: "Network Policies"
description: "Kubernetes NetworkPolicies for namespace isolation and traffic control"
---

# Network Policies

NetworkPolicies provide namespace isolation and traffic control for the Raspberry Pi 5 Kubernetes homelab cluster, restricting pod-to-pod communication to only what's necessary.

## Overview

- **CNI:** Calico v3.33.1 (native NetworkPolicy support)
- **Service Mesh:** Istio Ambient (mTLS via HBONE tunneling)
- **Deployment:** Managed by ArgoCD at sync-wave `-40`
- **Approach:** Zero-trust (default-deny with explicit allow rules)
- **Namespaces Protected:** 18 (added default, argocd, synology-csi, kube-system, tigera-operator 2026-02-15; Calico ICMP policy 2026-02-27)

## Architecture

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                        NETWORK SEGMENTATION OVERVIEW                         │
└─────────────────────────────────────────────────────────────────────────────┘

                              ┌─────────────────┐
                              │   EXTERNAL      │
                              │   TRAFFIC       │
                              └────────┬────────┘
                                       │
                              ┌────────▼────────┐
                              │   lan-gateway   │
                              │  (policy ✅)    │
                              └────────┬────────┘
                                       │
       ┌───────────────────────────────┼───────────────────────────────┐
       │                               │                               │
┌──────▼──────┐               ┌────────▼────────┐              ┌───────▼───────┐
│  localstack │               │  argo-workflows │              │    ArgoCD     │
│   (S3 API)  │               │   (CI/CD UI)    │              │  (planned)    │
└──────┬──────┘               └────────┬────────┘              └───────────────┘
       │                               │
       │ S3                            │ artifacts
       │                               │
┌──────▼──────┐               ┌────────▼────────┐
│   velero    │               │  Backblaze B2   │
│  (backups)  │               │   (external)    │
└─────────────┘               └─────────────────┘

┌─────────────────────────────────────────────────────────────────────────────┐
│                           MONITORING FLOW                                    │
└─────────────────────────────────────────────────────────────────────────────┘

┌─────────────┐     metrics     ┌─────────────┐     metrics     ┌─────────────┐
│  PROMETHEUS │────────────────▶│ ALL SYSTEMS │◀────────────────│  GRAFANA    │
│  (default)  │                 │  (port 80xx)│                 │  (default)  │
└─────────────┘                 └─────────────┘                 └─────────────┘

┌─────────────┐     logs        ┌─────────────┐     alerts      ┌─────────────┐
│    ALLOY    │────────────────▶│    LOKI     │────────────────▶│ALERTMANAGER │
│   (loki)    │     :3100       │   (loki)    │     :9093       │  (default)  │
└─────────────┘                 └─────────────┘                 └─────────────┘

┌─────────────────────────────────────────────────────────────────────────────┐
│                        ISTIO AMBIENT MESH (mTLS)                            │
└─────────────────────────────────────────────────────────────────────────────┘

  Meshed Namespaces: default, loki, argo-workflows, localstack, unipoller, trivy-system

  Pod ──────▶ ztunnel ══════════════════════▶ ztunnel ──────▶ Pod
       local   (HBONE tunnel on port 15008)    remote
       proxy    encrypted mTLS traffic         proxy
```

## Protected Namespaces

**28 of 34 namespaces carry Kubernetes NetworkPolicies — 35 policies in total** (verified
2026-12-19). `calico-system` is listed below but has none of its own: since Calico 3.33 it is covered by the operator's Calico policy tier ([see below](#the-operators-calico-system-tier-calico-333)). Ports listed are the application-specific ones; DNS (53), HTTPS
(443), the API server (6443) and the Istio ports (15008/15012/15017) are
covered by the [universal patterns](#universal-patterns) below and omitted here.

| Namespace | Purpose | Mesh Status | Key Ports |
|-----------|---------|-------------|-----------|
| argo-events | Webhook event sources, NATS JetStream | Ambient | 4222, 6222, 7777, 8222, 12000 |
| argo-workflows | CI/CD pipelines | Ambient | 2746, 4566, 5000, 9090 |
| argocd | GitOps controller | No | 8080, 6379, 5556/5557 (Dex) |
| calico-system | CNI | No | 5443 |
| cert-manager | TLS certificates | No | 9402 |
| chaos-mesh | Chaos engineering | No | 2333, 10080, 31766, 31767 |
| default | Monitoring stack, blackbox-exporter | Ambient | 3000, 9090, 9093, 9115, 9100 |
| external-dns | DNS management | No | 7979, 8080, 8888 |
| falco | Runtime security | No | 2801, 2802, 6379, 8765 |
| flink-demo | Flink streaming jobs | Ambient | 6123, 6124, 8081, 9092 |
| flink-operator | Flink operator | Ambient | 8081, 9443 |
| gatekeeper-system | Admission control | No | 8443, 8888, 9090 |
| istio-system | Service mesh control plane, LAN gateway | No | 15010, 15014, 15020; 80, 443 (gateway pods) |
| kafka | Kafka brokers | Ambient | 9090–9092 |
| kube-system | CoreDNS, metrics-server, sealed-secrets | No | 9153, 10255 |
| **lifeonabike** | **Public blog + Cloudflare tunnel** | **No** | **7844, 8080, 12000** |
| localstack | S3 emulator for Argo artifacts | Ambient | 4566 |
| loki | Log aggregation | Ambient | 3100, 7946, 9095, 12345 |
| metallb-system | Load balancer | No | 9120, 9443 |
| oauth2-proxy | GitHub SSO forward-auth | No | 4180 |
| strimzi-system | Kafka operator | Ambient | 9090–9092 |
| synology-csi | Storage driver | No | 3260 (iSCSI), 9808 |
| tempo | Distributed tracing | No | 3200, 4317, 4318 |
| tigera-operator | Calico management | No | 5443 |
| trivy-system | Vulnerability scanning | Ambient | 4954, 8080 |
| unipoller | UniFi metrics | Ambient | 8443, 9130 |
| uptime-kuma | Status page + monitor probes | No | 3001, and the ports it monitors |
| velero | Backup/restore | No | 4566, 8085 |
| zot | OCI registry | No | 5000 |

Namespaces with **no** NetworkPolicy: `kube-public`, `kube-node-lease`,
`secrets-source`, `velero-test`, `velero-restore-test`. All five hold zero pods.
`velero-restore-test` is created transiently by the monthly restore validator,
so pods do appear in it during that run.

Regenerate this list rather than hand-editing it:

```bash
kubectl get netpol -A -o json | python3 -c "
import json,sys,collections
pol=collections.Counter()
for n in json.load(sys.stdin)['items']:
    pol[n['metadata']['namespace']] += 1
print(f'{len(pol)} namespaces, {sum(pol.values())} policies')
for ns in sorted(pol): print(f'  {ns:<20} {pol[ns]}')"
```

### lifeonabike — the public one, and the last to get a policy

Added 2026-10-29 in PR #1087. It was the **only namespace with a genuinely
public ingress and no NetworkPolicy at all**, while every other workload
namespace already default-denied both directions.

Three policies rather than one, because a single namespace-wide policy would
have to grant the union of both workloads' needs — handing the public-facing
nginx pod the internet egress that only cloudflared requires:

| Policy | Selects | Allows |
|---|---|---|
| `lifeonabike-default-deny` | all pods | DNS egress only |
| `lifeonabike-web` | `app.kubernetes.io/name: lifeonabike-web` | ingress :8080 from istio-system (LAN gateway), cloudflared, uptime-kuma, blackbox-exporter |
| `lifeonabike-cloudflared` | `app.kubernetes.io/name: cloudflared` | egress to the Cloudflare edge (7844 UDP/TCP, 443, RFC1918 excluded), `web`:8080, `argo-events`:12000 |

Two requirements that are easy to miss:

- **cloudflared proxies a hostname that leaves the namespace.** Its config maps
  `build-webhook.n37.ca` to the GitHub EventSource in `argo-events` on **12000**.
  Drop that rule and the site keeps serving perfectly while silently never
  rebuilding on merge again.
- **Ports are the pod's 8080, not the Service's 80.** NetworkPolicy is evaluated
  after kube-proxy DNAT.

`lifeonabike` is **not** ambient-meshed, which is why these carry none of the
HBONE `:15008` or ztunnel link-local rules the meshed namespaces have. Enrolling
the namespace without adding them first breaks all traffic.

## Universal Patterns

### DNS Resolution

All namespaces require DNS egress to CoreDNS in kube-system:

```yaml
egress:
  - to:
      - namespaceSelector:
          matchLabels:
            kubernetes.io/metadata.name: kube-system
        podSelector:
          matchLabels:
            k8s-app: kube-dns
    ports:
      - protocol: UDP
        port: 53
      - protocol: TCP
        port: 53
```

:::warning AND vs OR Semantics
`namespaceSelector` and `podSelector` must be in the **same** list item (AND logic). If they are **separate** list items, it becomes OR logic -- allowing all pods in kube-system, not just kube-dns.
:::

### Kubernetes API Access

Applications needing cluster interaction require both ClusterIP and control plane access:

```yaml
egress:
  # Kubernetes API ClusterIP (service proxy)
  - to:
      - ipBlock:
          cidr: 10.96.0.1/32
    ports:
      - protocol: TCP
        port: 443
  # Control plane nodes (direct API server)
  - to:
      - ipBlock:
          cidr: 10.0.10.0/24
    ports:
      - protocol: TCP
        port: 6443
```

**Why both?** With Calico CNI, some K8s API calls route through the ClusterIP (10.96.0.1:443) while others connect directly to the control plane network (10.0.10.0/24:6443). Both must be allowed for reliable API access.

### Prometheus Metrics Scraping

All monitored namespaces allow ingress from the default namespace where Prometheus runs:

```yaml
ingress:
  - from:
      - namespaceSelector:
          matchLabels:
            kubernetes.io/metadata.name: default
    ports:
      - protocol: TCP
        port: <metrics-port>
```

### External HTTPS Access

For namespaces requiring internet access (registries, APIs):

```yaml
egress:
  - to:
      - ipBlock:
          cidr: 0.0.0.0/0
          except:
            - 10.0.0.0/8       # Block private ranges
            - 172.16.0.0/12
            - 192.168.0.0/16
    ports:
      - protocol: TCP
        port: 443
```

## A scrape needs BOTH sides of the policy

:::danger The most common way a new exporter silently never appears
Adding a metrics endpoint requires **two** policy changes, in **two** namespaces:

1. **Ingress** on the exporter's namespace — let Prometheus in on the port
2. **Egress** on the `default` namespace — let Prometheus *out* to that port

Both `synology-csi` and `default` run default-deny policies with explicit port allowlists. Changing one and not the other produces a target that is discovered, has an endpoint, passes its kubelet readiness probe, and never yields a single sample.

Cost 38 minutes and a `TargetDown` page on 2026-09-10 when `pvc-writability-prober` shipped with 9310 added to the destination ingress only.
:::

### Why it is hard to spot

Every individual check reports healthy:

| Check | Result |
|---|---|
| ServiceMonitor discovered | target present in Prometheus |
| Destination namespace ingress | port allowed, policy synced |
| Service endpoints | pod IP present |
| kubelet readinessProbe on the port | **passing** |
| Scrape from a pod in the *same* namespace | **works** |
| Scrape from Prometheus | `connection reset by peer` |

The failure only appears when you compare against a **working** exporter and then read the *source* namespace's egress rules. Note that the symptom is a **reset**, not a timeout — an egress denial rejects rather than blackholes, which is easy to misread as an application fault.

### The check that settles it

```bash
# Does Prometheus's own namespace permit egress to this port?
kubectl -n default get networkpolicy -o json \
  | grep -o '"port": *<PORT>' || echo "NOT ALLOWED — add it"

# Control: prove the path works for an exporter that already scrapes
kubectl -n default exec prometheus-kube-prometheus-stack-prometheus-0 -c prometheus -- \
  timeout 10 wget -qO- http://<working-exporter-ip>:9300/metrics | head -2
```

Always run the control. A failing scrape with no known-good comparison is indistinguishable from a broken exporter.

### Ports currently allowed for scraping

The `default` namespace egress allowlist is long and grows with every new exporter. Recent additions:

| Port | Exporter |
|---|---|
| 9300 | `pvc-mount-monitor` (synology-csi) |
| 9310 | `pvc-writability-prober` (synology-csi) |

This is the same class of failure as the argocd repo-server port drift (8082 → 8084 across an upgrade): **an allowlist that must be updated by hand, with no signal when it is not.**

## Istio Ambient Mesh Patterns

Istio Ambient uses transparent proxy (TPROXY) which **preserves source IPs**. This has critical implications for NetworkPolicies:

### Key Concepts

1. **HBONE Tunnel (Port 15008):** All mesh traffic is tunneled over mTLS on port 15008
2. **Source IP Preserved:** NetworkPolicies see the original source namespace, not istio-system
3. **Application-port rules only bind non-meshed sources.** Allow the application
   port for traffic from non-meshed pods (and the node / kubelet), and 15008 for
   meshed sources. Between two meshed pods, only the 15008 rule is evaluated —
   see the warning below.

:::danger Between two meshed pods, application-port rules are not enforced

HBONE traffic reaches the destination pod on 15008, and ztunnel then delivers
the connection **inside that pod's network namespace**. NetworkPolicy sees the
15008 packet and nothing else, so a rule such as "4222 from `podSelector: {}`"
in an ambient namespace documents intent but restricts nothing for meshed
callers.

Verified 2026-11-15: from meshed `default/prometheus`, NATS 4222 and its
monitoring port 8222 in `argo-events` both answered, although the policy admits
them only from inside `argo-events`. A non-meshed control (cert-manager 9403,
not admitted) timed out as expected.

At that date all 11 ambient namespaces admitted 15008 **from anywhere** and the
cluster had no Istio `AuthorizationPolicy`, so any meshed pod could reach any
port on any other meshed pod. Restricting the 15008 rule's `from` restores
namespace-level control; port-level control between meshed pods needs Istio
`AuthorizationPolicy` (enforced by ztunnel). Tracked as O8 in the homelab
`TODO.md`.

:::

### Pattern for Meshed Namespaces

```yaml
ingress:
  # Allow ztunnel to terminate HBONE and originate app connections
  - from:
      - namespaceSelector:
          matchLabels:
            kubernetes.io/metadata.name: istio-system
    ports:
      - protocol: TCP
        port: 15008  # HBONE mTLS tunnel
      - protocol: TCP
        port: <app-port>  # Application port (ztunnel originates connection)

  # Allow from actual source namespace (transparent proxy preserves source IP)
  - from:
      - namespaceSelector:
          matchLabels:
            kubernetes.io/metadata.name: <source-namespace>
    ports:
      - protocol: TCP
        port: 15008
      - protocol: TCP
        port: <app-port>

egress:
  # Allow mesh communication to Istio control plane
  - to:
      - namespaceSelector:
          matchLabels:
            kubernetes.io/metadata.name: istio-system
    ports:
      - protocol: TCP
        port: 15008  # ztunnel HBONE
      - protocol: TCP
        port: 15012  # istiod gRPC
      - protocol: TCP
        port: 15017  # istiod webhook
```

### Example: Meshed Namespace (localstack)

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: localstack-network-policy
  namespace: localstack
spec:
  podSelector: {}
  policyTypes:
    - Ingress
    - Egress
  ingress:
    # Istio ztunnel (HBONE termination + app port origin)
    - from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: istio-system
      ports:
        - protocol: TCP
          port: 15008
        - protocol: TCP
          port: 4566
    # Velero direct access (transparent proxy preserves source)
    - from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: velero
      ports:
        - protocol: TCP
          port: 4566
    # Argo Workflows via mesh
    - from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: argo-workflows
      ports:
        - protocol: TCP
          port: 15008
        - protocol: TCP
          port: 4566
    # Prometheus from default namespace
    - from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: default
      ports:
        - protocol: TCP
          port: 15008
        - protocol: TCP
          port: 4566
  egress:
    # DNS (AND semantics: kube-system namespace AND kube-dns pods)
    - to:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: kube-system
          podSelector:
            matchLabels:
              k8s-app: kube-dns
      ports:
        - protocol: UDP
          port: 53
        - protocol: TCP
          port: 53
    # Istio mesh
    - to:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: istio-system
      ports:
        - protocol: TCP
          port: 15008
        - protocol: TCP
          port: 15012
        - protocol: TCP
          port: 15017
```

## Calico NetworkPolicies

Kubernetes NetworkPolicies only support TCP, UDP, and SCTP. For ICMP traffic, **Calico NetworkPolicies** are required.

### Blackbox Exporter ICMP Egress

The blackbox-exporter needs ICMP egress to ping infrastructure targets. A Calico NetworkPolicy allows this:

```yaml
apiVersion: projectcalico.org/v3
kind: NetworkPolicy
metadata:
  name: allow-egress-icmp-calico
  namespace: default
spec:
  selector: app == 'blackbox-exporter'
  types:
    - Egress
  egress:
    - action: Allow
      destination:
        nets:
          - 10.0.1.1/32     # Gateway
          - 10.0.1.204/32   # Synology NAS
          - 8.8.8.8/32      # Google DNS
      protocol: ICMP
```

:::warning Calico Selector Syntax
Calico NetworkPolicy uses its own expression syntax (`app == 'blackbox-exporter'`), not the Kubernetes label selector format (`matchLabels: {app: blackbox-exporter}`).
:::

### The operator's `calico-system` tier (Calico 3.33+)

Since Calico 3.33.1 (2026-11-28), tigera-operator creates a `calico-system` **policy tier**
(order 100, `defaultAction: Deny`) with its own policies:

| Policy | Selects | Effect |
|---|---|---|
| `calico-system.default-deny` | every pod in `calico-system` except calico-apiserver | deny anything the tier's other policies do not allow |
| `calico-system.apiserver-access` | calico-apiserver | API traffic in; DNS and the Kubernetes API out |
| `calico-system.kube-controller-access` | calico-kube-controllers | metrics (9094) only from `tigera-prometheus`, a Calico Enterprise namespace |
| `calico-system.allow-prometheus-kube-controllers` | calico-kube-controllers | **ours** (homelab #1277): 9094 from the Prometheus pods in `default` |
| `calico-system.calico-webhooks` | `k8s-app == 'calico-webhooks'` | operator-created on 2026-12-05 (APIServer component): 6443 in from the API server; nothing in this cluster carries that label yet, so it selects no pods |

Without the last one Prometheus lost the kube-controllers target right after the upgrade (107/108)
while the node itself still got a 200 from the pod. The allow has to live **in that tier**: the tier
is evaluated before `default` and denies what its own policies leave unmatched, so an allow in our
own tier is never reached. The operator leaves the extra policy alone. calico-node and Typha are
hostNetwork, so these pod policies do not select them; the `csi-node-driver` pods are selected but
need no inbound traffic.

```yaml
apiVersion: projectcalico.org/v3
kind: NetworkPolicy
metadata:
  name: calico-system.allow-prometheus-kube-controllers
  namespace: calico-system
spec:
  tier: calico-system
  order: 0
  selector: k8s-app == 'calico-kube-controllers'
  types: [Ingress]
  ingress:
    - action: Allow
      protocol: TCP
      source:
        namespaceSelector: kubernetes.io/metadata.name == 'default'
        selector: app.kubernetes.io/name == 'prometheus'
      destination:
        ports: [9094]
```

## Namespace Policy Details

### trivy-system

Vulnerability scanner. Scan jobs and the operator call trivy-server (port 4954) inside the
namespace; since 2026-11-21 the Argo Workflows image builds call it too (the image-gate scan).
Summary of the live policy (verified 2026-11-21; source `manifests/base/network-policies/trivy-system/`):

| Direction | Peer | Ports | Why |
|---|---|---|---|
| ingress | pods in trivy-system | 4954, 8080 | scan jobs -> trivy-server; metrics |
| ingress | namespaces `default`, `trivy-system`, `argo-workflows` | 15008 (HBONE) | meshed callers: Prometheus, the scan jobs, the image-gate scan |
| ingress | `169.254.7.127/32` | any | kubelet probes via the ambient link-local SNAT address |
| ingress | namespace `default` | 8080 | Prometheus scrape (non-HBONE path) |
| egress | any | 15008 | HBONE to meshed pods |
| egress | pods in trivy-system | 4954 | scan jobs -> trivy-server |
| egress | kube-dns; API server (10.96.0.1:443, 10.0.10.0/24:6443) | 53, 443, 6443 | DNS and the Kubernetes API |
| egress | lan-gateway pods in istio-system | 443 | `registry.k8s.n37.ca` (local images) |
| egress | internet (RFC 1918 excluded) | 443 | registries, vulnerability DB |
| egress | istio-system | 15008, 15012, 15017 | ztunnel / istiod |

Between two meshed pods only the 15008 rule is evaluated, so which identity may reach which
port is decided by the namespace's Istio `AuthorizationPolicy` (`trivy-system-allow`): Prometheus
on 8080, `trivy-operator` and `argo-workflows/argo-workflow` on 4954.

:::warning An egress ipBlock for a LoadBalancer IP never matches
The registry egress used to be `ipBlock: 10.0.10.11/32` (the gateway's MetalLB address). kube-proxy
DNATs that to a gateway pod IP before Calico evaluates egress, and pod IPs are in the excluded
`192.168.0.0/16`, so **no `registry.k8s.n37.ca` image was ever scanned** until it was replaced with
the pod selector above (homelab PR #1229, 2026-11-20).
:::

### cert-manager

TLS certificate management with webhook access from control plane.

```yaml
ingress:
  # Webhook from control plane nodes
  - from:
      - ipBlock:
          cidr: 10.0.10.0/24
    ports:
      - protocol: TCP
        port: 10250
  # Prometheus metrics
  - from:
      - namespaceSelector:
          matchLabels:
            kubernetes.io/metadata.name: default
    ports:
      - protocol: TCP
        port: 9402
  # Intra-namespace communication
  - from:
      - podSelector: {}
    ports:
      - protocol: TCP
        port: 9402

egress:
  # DNS, K8s API
  # External HTTPS (Let's Encrypt, Cloudflare API)
  # Intra-namespace
```

### external-dns

DNS record management with UniFi controller access.

```yaml
ingress:
  # Prometheus (external-dns + unifi-webhook metrics)
  - from:
      - namespaceSelector:
          matchLabels:
            kubernetes.io/metadata.name: default
    ports:
      - protocol: TCP
        port: 7979   # external-dns metrics
      - protocol: TCP
        port: 8080   # unifi-webhook metrics
  # Intra-namespace (unifi-webhook internal)
  - from:
      - podSelector: {}
    ports:
      - protocol: TCP
        port: 8888   # webhook API

egress:
  # DNS, K8s API
  # Cloudflare API (external HTTPS)
  # UniFi controller (specific external IPs)
  - to:
      - ipBlock:
          cidr: 10.0.1.1/32
    ports:
      - protocol: TCP
        port: 443
      - protocol: TCP
        port: 8443
```

### metallb-system

Load balancer with memberlist clustering.

**Note:** Layer 2 ARP/GARP announcements bypass NetworkPolicy (Layer 2 vs Layer 3/4).

**Note:** The speakers run with `hostNetwork: true`, so pod NetworkPolicy does not
apply to them at all — neither their metrics port (9120) nor memberlist (7946),
which runs only between speakers. Both are governed by each node's ufw instead
(see [Installation → Firewall](../kubernetes/installation.md#firewall-node-only)).
The policy below covers only the controller, which is an ordinary pod.

```yaml
ingress:
  # Prometheus metrics (controller only, HTTPS)
  - from:
      - namespaceSelector:
          matchLabels:
            kubernetes.io/metadata.name: default
    ports:
      - protocol: TCP
        port: 9120
  # Webhook from control plane
  - from:
      - ipBlock:
          cidr: 10.0.10.0/24
    ports:
      - protocol: TCP
        port: 9443

egress:
  # DNS, K8s API
```

## ArgoCD Deployment

NetworkPolicies are deployed via ArgoCD using Kustomize at sync-wave `-40` (early in deployment order).

**Application:** `manifests/applications/network-policies.yaml`

**Directory Structure:**

```
manifests/base/network-policies/
├── kustomization.yaml
├── default/
│   ├── network-policy.yaml
│   └── calico-network-policy-allow-egress-icmp.yaml  # Calico ICMP
├── argocd/
│   └── network-policy.yaml
├── istio-system/
│   └── network-policy.yaml
├── gatekeeper-system/
│   └── network-policy.yaml
├── localstack/
│   └── network-policy.yaml
├── unipoller/
│   └── network-policy.yaml
├── loki/
│   └── network-policy.yaml
├── trivy-system/
│   └── network-policy.yaml
├── velero/
│   └── network-policy.yaml
├── argo-workflows/
│   └── network-policy.yaml
├── cert-manager/
│   └── network-policy.yaml
├── external-dns/
│   └── network-policy.yaml
├── metallb-system/
│   └── network-policy.yaml
├── falco/
│   └── network-policy.yaml
├── synology-csi/
│   └── network-policy.yaml
├── kube-system/
│   └── network-policy.yaml
└── tigera-operator/
    └── network-policy.yaml
```

## Adding New Policies

:::danger Step 0 — is this namespace already something's probe target?
Before writing a single rule, check whether anything **outside** the namespace
already reaches into it. A default-deny policy silently breaks every such caller,
and the obvious tests will not catch it.

```bash
NS=<namespace>

# 1. SLO / blackbox probe targets — a static_configs list, NOT a CRD
grep -n "$NS" ../homelab/manifests/base/kube-prometheus-stack/values.yaml

# 2. Uptime Kuma monitors — several target the ClusterIP, not the public URL
grep -n "$NS" ../homelab/manifests/base/uptime-kuma/monitor-baseline-configmap.yaml

# 3. The CRD-shaped probers
kubectl get servicemonitor,podmonitor,probe -A -o json \
  | jq -r --arg ns "$NS" '.items[] | select(tostring | contains($ns)) | "\(.kind) \(.metadata.namespace)/\(.metadata.name)"'
```

**Searching only (3) is not enough, and that mistake has been made here.** On
2026-10-29 the new `lifeonabike` policy (PR #1087) was verified by searching
ServiceMonitor / PodMonitor / Probe CRDs, which returned nothing, and the
conclusion recorded was "nothing in-cluster probes lifeonabike". blackbox's
targets are a `static_configs` list inside kube-prometheus-stack's `values.yaml`
— a CRD search **structurally cannot see them**.

The result: `EndpointDown` at severity **critical** for two and a half days, plus
both SLO burn-rate alerts and finally `SLOErrorBudgetExhausted` at 90.13%
30-day availability. Fixed in PR #1105.

Live-traffic testing could not catch it either — every public path and all 12
sitemap URLs returned 200 the whole time, because **only the internal probe was
blocked**. The thing whose entire job is to notice this was the thing that got
cut off.

The reciprocal guidance already existed in
[Adding a new SLO target](../monitoring/slos.md#adding-a-new-slo-target) step 4,
which says to check that the destination namespace admits
`app=blackbox-exporter`. It just wasn't reachable from this direction. Now it is.
:::

### Step 1: Create Policy File

```bash
mkdir -p manifests/base/network-policies/<namespace>/
```

### Step 2: Define NetworkPolicy

Use the universal patterns above as a starting point. Key decisions:

1. **Is namespace on Istio mesh?** Add HBONE port 15008 rules
2. **Does it need K8s API?** Add both ClusterIP and control plane egress
3. **Does it need external access?** Add HTTPS egress with private range exclusions
4. **Does it have intra-namespace communication?** Add podSelector: {} rules

### Step 3: Update Kustomization

```yaml
# manifests/base/network-policies/kustomization.yaml
resources:
  # ... existing policies
  - <namespace>/network-policy.yaml
```

### Step 4: Test

```bash
# Dry-run validation
kubectl apply --dry-run=client -f manifests/base/network-policies/<namespace>/

# Apply manually to test
kubectl apply -f manifests/base/network-policies/<namespace>/

# Verify functionality
kubectl exec -n <namespace> <pod> -- wget -qO- --timeout=5 http://<target>
```

### Step 5: Commit

```bash
git add manifests/base/network-policies/
git commit -m "feat: Add NetworkPolicy for <namespace>"
git push
```

## Gotchas

These are the failure modes that have actually bitten us. Read this section before debugging — every one of these has cost a session at least once.

### HBONE bypass requires BOTH ends ambient-meshed

A common assumption: "the destination namespace has a bare HBONE allow on port 15008, so all in-cluster traffic to it works." It doesn't. Istio Ambient's source-side ztunnel only **uses** HBONE if the destination has a meshed target. If the destination namespace lacks the `istio.io/dataplane-mode=ambient` label, traffic from a meshed pod goes direct TCP — the source pod IP is the literal sender, and the bare HBONE rule is irrelevant.

**Example** (blackbox-exporter SLO probes, 2026-06-02): blackbox is in `default` (ambient). Probing `argo-workflows-server.argo-workflows:2746` worked because both ns are ambient — HBONE bypass on port 15008 carries the traffic. Probing `zot.zot:5000/v2/` timed out because zot is NOT meshed — the source IP was the blackbox pod, but the zot NetworkPolicy didn't list blackbox as an allowed ingress source.

**Fix pattern**: when source is meshed and destination is *not*, add an explicit ingress rule on the destination NetworkPolicy:

```yaml
- from:
    - namespaceSelector:
        matchLabels:
          kubernetes.io/metadata.name: <source-ns>
      podSelector:
        matchLabels:
          app: <source-app>
  ports:
    - protocol: TCP
      port: <app-port>
```

### NetworkPolicy fixes need both directions — including same-namespace

Adding an ingress allow on the destination's NetPol is half the work — the source namespace's egress NetPol must also permit the destination port. **The same applies to same-namespace traffic** when the policy declares `policyTypes: [Egress]`. Pod-to-pod within a namespace is denied by default in that case unless there's an explicit intra-ns allow rule.

**Five instances of this bit us during the PVC RO automation rollout in 2026-06**:

| PR | Missing piece | Symptom |
|---|---|---|
| #736 | `synology-csi` ingress :9300 | Prom scrape into the namespace failed |
| #738 | `default` egress :9300 | Prom scrape couldn't leave default ns |
| #739 + #746 | `synology-csi` egress :9090 | remediator curl to Prom timed out |
| #747 | `default` ingress :9090 from `synology-csi` | remediator curl to Prom timed out |
| #763 | `synology-csi` intra-ns egress :9300 | remediator curl to monitor pods (same ns!) timed out |

The last one is the trap — both the source pod (`pvc-ro-remediator`) and destination (`pvc-mount-monitor`) lived in `synology-csi`. The instinct is "they're in the same namespace, no policy needed." When the policy declares `Egress`, that instinct is wrong.

**Cross-component path checklist.** Before opening a PR that introduces a new cross-pod metric scrape or API call, verify all four corners:

1. **Source-side egress** — the source pod's namespace allows outbound on the destination port
2. **Destination-side ingress** — the destination pod's namespace allows inbound on that port from the source namespace
3. **If same-namespace**: there's an explicit intra-ns allow rule (egress AND ingress with `kubernetes.io/metadata.name: <same-ns>` selectors)
4. **If cross-node and meshed**: bare port 15008 (HBONE) ingress/egress rules; ztunnel link-local `169.254.7.127/32` rule

**Debug pattern**:

```bash
# From inside the source pod, test the path
kubectl -n <src-ns> exec <pod> -- wget --timeout=8 -qO- "http://<svc>.<dst-ns>:<port>/path"

# If timeout: check both directions
kubectl get networkpolicy -n <dst-ns> -o yaml | yq '.items[].spec.ingress'
kubectl get networkpolicy -n <src-ns> -o yaml | yq '.items[].spec.egress'

# If same-namespace, verify there's an intra-ns rule
kubectl get networkpolicy -n <ns> -o json | jq '
  .items[].spec.egress[] | select(.to[]?.namespaceSelector.matchLabels."kubernetes.io/metadata.name" == "<ns>")
'
```

### Pod-to-MetalLB VIP hairpin (kube-proxy KUBE-EXT chain)

Pods can resolve `*.k8s.n37.ca` to the LAN gateway's MetalLB VIP `10.0.10.11` via split-horizon DNS, but most pods *cannot* reach that VIP. The kube-proxy `KUBE-EXT-<svc>` chain only DNATs LoadBalancer external IPs for traffic with iptables `--src-type LOCAL` (= the node itself originated the packet). Pod traffic fails that check and the packet is left undelivered.

**Workaround** for monitors/probes:

- **Mesh-meshed pods** can reach the VIP via ztunnel HBONE (which bypasses kube-proxy's broken path).
- **Non-meshed pods** must use the ClusterIP service DNS directly — e.g. `argocd-server.argocd:80`, not `argocd.k8s.n37.ca`.

This is why the SLO probe set is split into `blackbox-availability` (HTTPS via ingress — only works for ingresses that don't redirect across the hairpin) and `blackbox-availability-internal` (HTTP via ClusterIP — works universally).

See the [SLOs guide](../monitoring/slos.md#why-two-jobs) and [CoreDNS](../networking/coredns.md#public-service-through-split-horizon-argocdk8sn37ca) for more.

### Source IP of host-network traffic to pods on other nodes

Since 2026-11-06 the pod pool uses `IPIPCrossSubnet` (homelab #1119). All nodes share 10.0.10.0/24, so traffic from a host-network component, such as the kube-apiserver calling a webhook, reaches a pod on another node unencapsulated and **sourced from the node IP**. An `ipBlock` of `10.0.10.0/24` therefore matches it.

Before that, with IPIP `Always`, the same traffic left through `tunl0` and was sourced from that node's tunnel address inside 192.168.0.0/16. `ipBlock` rules for node IPs silently missed it, which is why several webhook policies use a bare port rule. Bare port rules still work and remain the safest choice for webhooks. If a node is ever added on another subnet, its traffic is encapsulated again and the old behaviour returns for that node.

## Troubleshooting

### Traffic Unexpectedly Blocked

1. **Check namespace labels:**

   ```bash
   kubectl get namespace <ns> --show-labels
   ```

   Ensure `kubernetes.io/metadata.name` label exists.

2. **For meshed namespaces, verify HBONE rules:**

   ```bash
   kubectl describe networkpolicy -n <ns> | grep 15008
   ```

3. **Check if source namespace is allowed (ingress side):**

   ```bash
   kubectl get networkpolicy -n <target-ns> -o yaml | yq '.items[].spec.ingress'
   ```

4. **Check if the source namespace's egress permits the destination port:**

   ```bash
   kubectl get networkpolicy -n <source-ns> -o yaml | yq '.items[].spec.egress'
   ```

   *Both* sides must permit the path. See the "fixes need both directions" gotcha above.

5. **If source is meshed and destination is not**, the HBONE bypass doesn't apply — the destination must allow the source pod explicitly on the application port.

### K8s API Timeout

Ensure BOTH API egress rules are present:

- `10.96.0.1/32:443` (ClusterIP)
- `10.0.10.0/24:6443` (control plane)

### Prometheus Scraping Failing

1. Verify ingress allows from `default` namespace
2. Check correct metrics port is allowed
3. For meshed namespaces, ensure port 15008 is also allowed

### Istio Mesh Traffic Blocked

1. Add HBONE port 15008 to both ingress AND egress
2. Allow from `istio-system` namespace for ztunnel
3. Allow from actual source namespace (transparent proxy preserves source IP)

## Rollback

### Delete Single Policy

```bash
kubectl delete networkpolicy -n <namespace> <policy-name>
```

### GitOps Rollback

```bash
git revert HEAD
git push
```

### Emergency: Delete All Policies

```bash
kubectl delete networkpolicy -A --all
```

## Related Documentation

- [Secrets Management](./secrets-management.md) - SealedSecrets for credentials
- [Velero](../applications/velero.md) - Backup solution with NetworkPolicy
- [Loki](../applications/loki.md) - Log aggregation with NetworkPolicy
- [Trivy Operator](../applications/trivy-operator.md) - Security scanning

## References

- [Kubernetes Network Policies](https://kubernetes.io/docs/concepts/services-networking/network-policies/)
- [Calico Network Policy](https://docs.tigera.io/calico/latest/network-policy/)
- [Istio Ambient NetworkPolicy](https://istio.io/latest/docs/ambient/usage/networkpolicy/)
- [Network Policy Editor](https://editor.networkpolicy.io/) - Visual policy builder

---

**Last Updated:** 2026-12-19
