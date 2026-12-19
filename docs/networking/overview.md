---
sidebar_position: 1
title: "Network Overview"
description: "Comprehensive network architecture documentation for the Raspberry Pi Kubernetes homelab cluster"
---

# Network Overview

This document describes the complete network architecture for the Raspberry Pi Kubernetes homelab cluster.

## Network Topology

```mermaid
graph TB
    Internet(("🌐 Internet"))

    subgraph UDR ["UniFi Dream Router — UDR7  ·  10.0.1.1"]
        Router["Routing · Firewall · DHCP · DNS\nCyberSecure Enhanced — IDS + Threat Prevention"]
    end

    subgraph SW ["UniFi USW-Pro-24-PoE"]
        Switch["24-Port PoE Managed Switch\nPowers all 5 Raspberry Pi nodes"]
    end

    subgraph VLAN1 ["VLAN 1 — Home  ·  10.0.1.0/24  ·  SSID: micro-net"]
        NAS["Synology DS925+  10.0.1.204\niSCSI · SMB · SNMP · DSM"]
        Devices1["Desktops · Laptops · Media"]
    end

    subgraph VLAN2 ["VLAN 2 — IoT  ·  10.0.2.0/24  ·  SSID: micro-iot"]
        IoT["Smart Home Devices\nisolated from home VLAN"]
    end

    subgraph VLAN10 ["VLAN 10 — Kubernetes  ·  10.0.10.0/24"]
        direction LR
        CP["control-plane\n10.0.10.214"]
        N1["node01\n10.0.10.235"]
        N2["node02\n10.0.10.211"]
        N3["node03\n10.0.10.244"]
        N4["node04\n10.0.10.220"]
    end

    subgraph VLAN20 ["VLAN 20 — Video  ·  10.0.20.0/24"]
        Cameras["IP Cameras · NVR\nisolated"]
    end

    subgraph VLAN99 ["VLAN 99 — Guest  ·  10.0.99.0/24  ·  SSID: micro-guest"]
        Guest["Guest Devices\ninternet-only, isolated"]
    end

    subgraph VLAN100 ["VLAN 100 — Work  ·  10.0.100.0/24"]
        Work["Work Devices · Corp VPN"]
    end

    Internet <--> UDR
    UDR <--> SW
    SW <--> VLAN1
    SW <--> VLAN2
    SW <--> VLAN10
    SW <--> VLAN20
    SW <--> VLAN99
    SW <--> VLAN100
    VLAN10 -->|"iSCSI  ·  port 3260"| NAS
```

## VLAN Configuration

| Name | VLAN ID | Subnet | Gateway | Purpose | SSID |
|------|---------|---------|---------|---------|------|
| Home | 1 | 10.0.1.0/24 | 10.0.1.1 | Primary home network, NAS, gateway | micro-net |
| IoT | 2 | 10.0.2.0/24 | 10.0.2.1 | Internet of Things devices (isolated) | micro-iot |
| Kubernetes | 10 | 10.0.10.0/24 | 10.0.10.1 | Kubernetes cluster nodes and services | — |
| Video | 20 | 10.0.20.0/24 | 10.0.20.1 | IP cameras and NVR (isolated) | — |
| Guest | 99 | 10.0.99.0/24 | 10.0.99.1 | Guest network (internet-only) | micro-guest |
| Work | 100 | 10.0.100.0/24 | 10.0.100.1 | Work devices and VPN | — |

## Wireless Networks

| SSID | VLAN ID | Subnet | Security | Notes |
|------|---------|---------|----------|-------|
| micro-net | 1 | 10.0.1.0/24 | WPA3 | Primary home network |
| micro-iot | 2 | 10.0.2.0/24 | WPA2 | IoT devices (legacy compatibility) |
| micro-guest | 99 | 10.0.99.0/24 | WPA3 | Guest access, isolated |

## Network Infrastructure

### Gateway/Router

- **Device:** UniFi Dream Router (UDR7)
- **IP Address:** 10.0.1.1
- **Management:** UniFi Network Application
- **Features:**
  - VLAN routing between subnets
  - DNS forwarding to Cloudflare (1.1.1.1, 1.0.0.1)
  - CyberSecure Enhanced by Proofpoint (IDS, ad-blocking, threat prevention)
  - RFC2136 support for dynamic DNS (to be configured)
  - DHCP server for all VLANs

### Switch

- **Device:** UniFi USW-Pro-24-PoE
- **Management IP:** 10.0.1.x (managed via UniFi Controller)
- **Power:** Powers all 5 Raspberry Pi nodes via PoE
- **Previous:** TP-Link TL-SG1008MP (replaced December 2025)

### DNS & Security

**Infrastructure as Code Management:**

- **[UniFi Terraform Configuration](terraform.md)** - Automated network infrastructure management
- Complete Terraform generation toolkit for UniFi components
- Version-controlled network policies and VLAN configurations
- Automated import and management of existing infrastructure

- **Primary DNS:** Cloudflare (1.1.1.1, 1.0.0.1)
- **Security Services:** UniFi CyberSecure Enhanced by Proofpoint
  - Intrusion Detection System (IDS)
  - Ad-blocking and malware prevention
  - Threat intelligence and reputation filtering
  - Content filtering
- **Status:** Integrated into UniFi OS, active across all VLANs
- **Previous Solution:** Pi-hole (retired; replaced by CyberSecure Enhanced, and its manifests have since been removed from the homelab repository)

## Kubernetes Cluster Network (VLAN 10)

```mermaid
graph TB
    subgraph NAS ["Synology DS925+  ·  10.0.1.204  (VLAN 1)"]
        Vol2["Volume 2 — HDD Pool\nRetain storage classes\n(Grafana, Prometheus, Loki …)"]
        Vol4["Volume 4 — SSD Pool\nDelete storage classes\n(build workspaces, ephemeral)"]
    end

    subgraph K8s ["Kubernetes Cluster  ·  VLAN 10  ·  10.0.10.0/24"]
        subgraph CP ["control-plane  ·  10.0.10.214"]
            APIServer["kube-apiserver · etcd\nkube-scheduler\nkube-controller-manager"]
        end

        subgraph Workers ["Worker Nodes (all: Ubuntu 24.04, K8s v1.37, 16 GB RAM, ARM64)"]
            N1["node01  ·  10.0.10.235"]
            N2["node02  ·  10.0.10.211"]
            N3["node03  ·  10.0.10.244"]
            N4["node04  ·  10.0.10.220"]
        end

        subgraph Networking ["Cluster Networking"]
            Calico["Calico CNI\nPod CIDR 192.168.0.0/16\nBGP, native routing (IPIP cross-subnet only)"]
            Istio["Istio Ambient Mesh\nmTLS via ztunnel (port 15008)"]
            MLB["MetalLB L2\nLB Pool 10.0.10.10–10.0.10.99"]
            Ingress["LAN gateway (Istio)\n10.0.10.11 (LoadBalancer)"]
        end

        subgraph Storage ["Storage"]
            CSI["Synology CSI Driver\ncsi.san.synology.com"]
            SvcCIDR["Service CIDR\n10.96.0.0/12"]
        end
    end

    CP & N1 & N2 & N3 & N4 -->|"iSCSI  ·  port 3260"| NAS
    CSI -->|"LUN provisioning via DSM API\nport 5000/5001"| NAS
    Vol2 -.->|"synology-iscsi-retain\nsynology-iscsi-delete"| CSI
    Vol4 -.->|"synology-iscsi-retain-ssd\nsynology-iscsi-delete-ssd"| CSI
    MLB --> Ingress
```

### Node IP Addresses

| Hostname | IP Address | MAC Address | Role | PoE Port |
|----------|------------|-------------|------|----------|
| control-plane | 10.0.10.214 | - | Control Plane | - |
| node01 | 10.0.10.235 | - | Worker | - |
| node02 | 10.0.10.211 | - | Worker | - |
| node03 | 10.0.10.244 | - | Worker | - |
| node04 | 10.0.10.220 | - | Worker | - |

:::info
All nodes are Raspberry Pi 5 (16GB) running Ubuntu 24.04.5 LTS with Kubernetes v1.37.3.
MAC addresses and PoE port mappings will be documented once collected.
:::

### Kubernetes Networking

#### CNI (Container Network Interface)

- **Plugin:** Calico v3.33.1 (via Tigera Operator v1.44.1)
- **Namespace:** `calico-system` (operator-managed)
- **Operator Namespace:** `tigera-operator`
- **Pod CIDR:** 192.168.0.0/16
- **Block Size:** /26 (64 IPs per node)
- **Encapsulation:** `IPIPCrossSubnet` (since 2026-11-06, homelab #1119). All nodes share 10.0.10.0/24, so cross-node pod traffic is routed natively over BGP on `eth0`. IP-in-IP would only be used for a node on another subnet, so the pod MTU stays at 1480. Before this it was `IPIP` (Always).
- **BGP:** Enabled
- **Network Policy:** Enabled and actively configured
- **Typha:** Deployed with topology spread constraints across all nodes (port 5473/tcp)

:::info Migration Note
Migrated from manifest-based Calico (kube-system) to Tigera Operator-managed (calico-system) in January 2026. The operator provides better lifecycle management and configuration via the Installation CR.
:::

**ArgoCD Application:** `tigera-operator` (sync-wave: -100)

Configuration, the IP pool, upgrades and the IPAM check: see [Calico (Tigera Operator)](./calico.md).

```yaml
# Key Installation CR settings
spec:
  variant: Calico
  calicoNetwork:
    bgp: Enabled
    ipPools:
      - cidr: 192.168.0.0/16
        encapsulation: IPIPCrossSubnet
        natOutgoing: Enabled
        blockSize: 26
    nodeAddressAutodetectionV4:
      kubernetes: NodeInternalIP
  typhaDeployment:
    spec:
      template:
        spec:
          topologySpreadConstraints:
            - maxSkew: 1
              topologyKey: kubernetes.io/hostname
              whenUnsatisfiable: ScheduleAnyway
```

#### Service Network

- **Service CIDR:** 10.96.0.0/12 (Kubernetes default)
- **DNS Service:** CoreDNS at 10.96.0.10
- **Cluster Domain:** cluster.local

### MetalLB Load Balancer

- **Mode:** Layer 2
- **IP Pool:** 10.0.10.10 - 10.0.10.99 (90 available IPs)
- **IP Pool Name:** first-pool
- **Auto-assign:** Enabled
- **Status:**
  - Assigned IPv4: 1 (lan-gateway-istio)
  - Available IPv4: 89

See the [MetalLB guide](../applications/metallb.md) for detailed configuration.

#### Allocated LoadBalancer IPs

| Service | Namespace | IP Address | Ports | Purpose |
|---------|-----------|------------|-------|---------|
| lan-gateway-istio | istio-system | 10.0.10.11 | 80, 443 | LAN gateway (Istio Gateway API) |

### Ingress Configuration

- **Gateway:** `istio-system/lan-gateway`, Gateway API class `istio` (istiod 1.31.6, ArgoCD app `istio-gateway`). Replaced ingress-nginx on 2026-11-15.
- **External IP:** 10.0.10.11 (via MetalLB; 10.0.10.10 was ingress-nginx's and is free)
- **TLS:** Let's Encrypt via cert-manager (Cloudflare DNS-01 challenge), one `Certificate` per host
- **Security Headers:** HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy (per-route filter)
- **TLS Hardening:** TLSv1.2+ (Envoy default)
- **Public Domain:** k8s.n37.ca
- **Forward-auth:** oauth2-proxy via Envoy ext_authz for workflows, falco, status, flink

See the [LAN Gateway guide](../applications/lan-gateway.md) for detailed configuration.

#### Hosts

argocd, grafana, workflows, falco, status, flink, localstack, registry and oauth
(`*.k8s.n37.ca`), plus the LAN path for `lifeonabike.ca` and `www.lifeonabike.ca`. The full table, with
backends and forward-auth, is in the [LAN Gateway guide](../applications/lan-gateway.md#hosts).

## External Services (VLAN 1 - Home Network)

| Service | IP Address | Purpose | Access |
|---------|------------|---------|--------|
| UniFi Gateway (UDR7) | 10.0.1.1 | Router, DHCP, DNS forwarder | HTTPS |
| Synology NAS (DS925+) | 10.0.1.204 | iSCSI storage, NFS, SMB | HTTPS, iSCSI |
| UniFi Controller | 10.0.1.1 | Network management | Built into UDR7 |

### Synology NAS Network Configuration

- **Hostname:** synology-nas (local DNS)
- **Management:** HTTPS on port 5001
- **iSCSI Target:** 10.0.1.204:3260
- **Services:**
  - iSCSI: Provides storage to Kubernetes via Synology CSI
  - SMB/NFS: File sharing
  - SNMP: Monitored by SNMP exporter (SNMPv3, port 161)
  - Docker: Container services (not used by K8s)

## DNS Configuration

### Internal DNS (Kubernetes)

- **Service:** CoreDNS
- **ClusterIP:** 10.96.0.10
- **Zone:** cluster.local
- **Upstream:** Host DNS (10.0.1.1 → Cloudflare)

### External DNS (deployed)

This section previously read "Planned" and described the UniFi provider as pending RFC2136 TSIG configuration. Both are out of date — corrected 2026-09-11.

Two external-dns instances run in the `external-dns` namespace, each with its **own** Cloudflare/UniFi credential. They do **not** share cert-manager's token, which is a separate secret.

| Instance | Provider | Zones | Sources | Credential |
|---|---|---|---|---|
| `external-dns-cloudflare` | cloudflare | `n37.ca`, `lifeonabike.ca` | ingress, service | `cloudflare-api-token` |
| `external-dns-unifi` | webhook → `external-dns-unifi-webhook` | `k8s.n37.ca`, `lifeonabike.ca` | ingress, service, **gateway-httproute**, **crd** | `unifi-*` |

Both run `--policy=upsert-only` with a TXT registry, so neither deletes records it no longer manages.

### Declaring records in git (DNSEndpoint)

`external-dns-unifi` has `--source=crd` enabled, so arbitrary records can be declared as `DNSEndpoint` objects instead of being hand-kept in the UniFi UI:

```yaml
apiVersion: externaldns.k8s.io/v1alpha1
kind: DNSEndpoint
spec:
  endpoints:
    - dnsName: nas.k8s.n37.ca
      recordType: A
      recordTTL: 300
      targets: ["10.0.1.204"]
```

Currently declared: `nas`, `udr` and `unvr` under `k8s.n37.ca`.

The motivation was concrete: the NAS and UDR were referenced by raw IP 17 and 16 times respectively across the manifests, and on 2026-09-08 the UNVR moved `10.0.20.130 → .131` with no signal beyond an Uptime Kuma monitor going red.

:::tip Why `.k8s.n37.ca` and not `.n37.ca`
`external-dns-unifi` already filters `k8s.n37.ca`, so records under it need **no domain-filter change** — only the record *source* changes, not which zones external-dns manages.
:::

:::danger Never add `--source=crd` to the Cloudflare instance
It filters `n37.ca`, which would match these records and publish RFC1918 targets to **public** DNS. Its sources are deliberately `ingress` and `service` only.
:::

### RFC1918 addresses must not reach public DNS

Until 2026-09-11 every `k8s.n37.ca` Ingress hostname resolved publicly to `10.0.10.10` — argocd, grafana, status, workflows, registry, oauth, falco, localstack, flink. Unroutable, so not an exploit path, but it disclosed the internal addressing scheme and the full service list to anyone who asked Cloudflare.

Fixed with `--exclude-target-net=10.0.0.0/8` on the Cloudflare instance. This is a property of *what may be published*, so it keeps holding as new Ingresses appear — unlike narrowing the domain filter, which would need revisiting whenever the naming scheme changed.

:::warning `upsert-only` means this does not remove existing records
The flag stops **new** RFC1918 targets being published. Records already in Cloudflare must be deleted separately, via the dashboard or API.
:::

### Verifying what is actually published requires DNS-over-HTTPS

:::danger `dig @1.1.1.1` does not leave this network
The UDR intercepts outbound DNS. `dig @192.0.2.1` — an **unroutable TEST-NET address** — still returns answers, which proves it.

A leak test using `dig` against public resolvers produced a **convincing false positive** on 2026-09-11: it showed newly created internal records resolving "publicly" when they were not published at all.

Use DoH instead:

```bash
curl -s -H 'accept: application/dns-json' \
  "https://cloudflare-dns.com/dns-query?name=nas.k8s.n37.ca&type=A" | jq .
```

And always include a control — a name you know *is* public — so a broken query is distinguishable from a genuine NXDOMAIN.
:::

### Certificates do not depend on these records

Both ClusterIssuers use **DNS-01 with Cloudflare**, with no HTTP-01 solver. cert-manager creates its own `_acme-challenge` TXT records through its own API token; the A records are never consulted.

This is also the only scheme that *could* work here: HTTP-01 needs Let's Encrypt to reach the host from the internet, which a LAN address cannot satisfy. So removing the public A records affects neither issuance nor renewal.

### DNS Flow

```
Client Query → UniFi Gateway (10.0.1.1) →
  ├─ CyberSecure Enhanced: Filters threats/ads
  ├─ Internal: Local DNS overrides
  └─ Upstream: Cloudflare 1.1.1.1/1.0.0.1
```

## TLS/SSL Certificates

- **Provider:** Let's Encrypt
- **ACME Challenge:** DNS-01 (via Cloudflare API)
- **Issuer:** ClusterIssuer (cert-manager)
- **Renewal:** Automatic (60 days before expiry)
- **Storage:** Kubernetes Secrets

See the [cert-manager guide](../applications/cert-manager.md) for detailed configuration.

### Certificate List

Ten Let's Encrypt certificates, one per LAN gateway host, all in `istio-system` (named `<host>-gw`) and issued by the `lets-encrypt-k8s-n37-ca-prod` ClusterIssuer; plus the Flink operator's self-signed webhook certificate. All 11 Ready as of 2026-12-19.

| Domain | Used By |
|--------|---------|
| `argocd.k8s.n37.ca` | Argo CD |
| `grafana.k8s.n37.ca` | Grafana |
| `workflows.k8s.n37.ca` | Argo Workflows |
| `falco.k8s.n37.ca` | Falcosidekick UI |
| `flink.k8s.n37.ca` | Flink dashboard |
| `localstack.k8s.n37.ca` | LocalStack |
| `registry.k8s.n37.ca` | Zot registry |
| `status.k8s.n37.ca` | Uptime Kuma |
| `oauth.k8s.n37.ca` | oauth2-proxy |
| `lifeonabike.ca`, `www.lifeonabike.ca` | lifeonabike.ca (LAN path) |

## Firewall & Security

### Inter-VLAN Routing

- **Default:** VLANs are isolated
- **Allowed Routes:**
  - Kubernetes VLAN (10) → Home VLAN (1): For NAS access
  - All VLANs → Internet via gateway
  - Guest VLAN (99): Isolated, internet-only

### Public Access

- **Port Forwarding:** Not configured — no ports exposed directly from the router
- **Cloudflare Tunnel:** ✅ Deployed — `lifeonabike.ca` and `build-webhook.n37.ca` are served via outbound tunnel (no inbound firewall rules required). See [Cloudflare Tunnel](cloudflare-tunnel.md) for architecture and setup.

### Network Policies (Kubernetes)

- **Status:** Active and enforced
- **CNI:** Calico (via Tigera Operator)
- **Policy Types:** Ingress and Egress
- **ArgoCD Application:** `network-policies`

**Default Policies:**

- Namespace isolation (deny-all by default)
- Allow DNS egress (UDP 53, TCP 53) to kube-system
- Allow Kubernetes API access
- Allow Prometheus scraping from monitoring namespace
- Allow istio-system control plane communication

**Namespace-specific Policies.** 28 of 34 namespaces carry their own policy as of 2026-12-19; representative examples:

- `istio-system` - Allow HBONE tunnel, istiod xDS, Prometheus scraping; `lan-gateway-ingress` admits 80/443 to the LAN gateway pods
- `gatekeeper-system` - Allow webhook calls, Prometheus scraping
- `localstack`, `unipoller`, `loki`, `trivy-system`, `velero`, `argo-workflows` - Application-specific rules
- `cert-manager`, `external-dns`, `metallb-system`, `falco` - Infrastructure rules

See [Network Policies](../security/network-policies.md) for detailed configuration.

## Monitoring & Observability

### Network Monitoring

- **UniFi Metrics:** Collected by UniFi Poller → Prometheus
  - Client connections
  - Bandwidth usage per device
  - PoE power consumption
  - Uplink statistics

- **SNMP Monitoring:**
  - Synology NAS via SNMP exporter
  - Network interface statistics on all nodes via node-exporter

- **Gateway Metrics:**
  - LAN gateway Envoy metrics (PodMonitor, port 15020) → Prometheus
  - Request rates, latencies, error rates per backend ("LAN Gateway (Istio)" dashboard)

### Service Mesh (Istio Ambient)

- **Status:** Deployed and active
- **Mode:** Ambient (sidecar-less architecture)
- **Version:** 1.31.6
- **Components:**
  - `istiod` - Control plane (1 replica)
  - `ztunnel` - Per-node DaemonSet for L4 mTLS
  - `istio-cni` - CNI plugin for traffic redirection
- **Namespace:** `istio-system`
- **Purpose:** Zero-trust networking, mTLS between services, traffic observability

**ArgoCD Applications:**

- `istio-base` (sync-wave: -45) - CRDs and base resources
- `istiod` (sync-wave: -44) - Control plane
- `istio-cni` (sync-wave: -42) - CNI plugin
- `istio-ztunnel` (sync-wave: -42) - ztunnel DaemonSet

:::tip Ambient Mode Benefits
Ambient mode eliminates per-pod sidecars, reducing resource overhead by ~90% compared to traditional sidecar injection. The ztunnel DaemonSet handles L4 mTLS transparently.
:::

## Network Performance

### Bandwidth

- **Internet Uplink:** Depends on ISP (document actual speed)
- **Internal Network:** 1 Gbps (switch ports)
- **Pi NIC:** 1 Gbps Ethernet (Raspberry Pi 5)
- **iSCSI Storage:** 1 Gbps (Synology to cluster)

### Latency

- **Pod-to-Pod (same node):** < 1ms (local)
- **Pod-to-Pod (cross-node):** 1-2ms (native BGP routing; no tunnel within 10.0.10.0/24)
- **Pod-to-External:** Depends on service location

## Troubleshooting

### Common Network Issues

#### Pod cannot reach external internet

**Symptoms:** Pods fail to connect to external services or download images.

**Diagnostic Steps:**

1. Check CoreDNS is running:

   ```bash
   kubectl get pods -n kube-system -l k8s-app=kube-dns
   ```

2. Check Calico pods running:

   ```bash
   kubectl get pods -n calico-system
   ```

3. Check node has default route:

   ```bash
   kubectl get nodes -o wide
   ```

#### LoadBalancer IP not assigned

**Symptoms:** Service stuck in `<pending>` state for external IP.

**Diagnostic Steps:**

1. Check MetalLB pods:

   ```bash
   kubectl get pods -n metallb-system
   ```

2. Check IP pool has available IPs:

   ```bash
   kubectl get ipaddresspool -n metallb-system
   ```

3. Verify Service type is LoadBalancer:

   ```bash
   kubectl get svc <service-name> -n <namespace>
   ```

#### Hostname not accessible

**Symptoms:** Cannot access a `*.k8s.n37.ca` hostname from browser.

**Diagnostic Steps:**

1. Check the LAN gateway is programmed and running:

   ```bash
   kubectl get gateway -n istio-system lan-gateway
   kubectl get pods,svc -n istio-system -l gateway.networking.k8s.io/gateway-name=lan-gateway
   ```

2. Check the host's route was accepted:

   ```bash
   kubectl get httproute -A
   kubectl describe httproute <name> -n <namespace>
   ```

3. Check DNS resolves to the gateway IP (10.0.10.11):

   ```bash
   nslookup <hostname>
   ```

4. Check TLS certificate:

   ```bash
   kubectl get certificate -n istio-system
   ```

#### Cannot ping hostNetwork pods on other nodes

**Symptoms:** Pods with `hostNetwork: true` cannot communicate across nodes.

**Root Cause:** Recorded as a Calico limitation with IP-in-IP (Always) encapsulation. Not re-tested since the pool moved to `IPIPCrossSubnet` on 2026-11-06, which removes the tunnel between nodes in the same subnet. It may no longer apply.

**Workaround:** Use pod network IPs instead of node IPs for inter-pod communication.

### Diagnostic Commands

```bash
# Check node network status
kubectl get nodes -o wide

# Check pod network (Calico via Tigera Operator)
kubectl get pods -n calico-system
kubectl get pods -n tigera-operator

# Check MetalLB status
kubectl get pods -n metallb-system
kubectl get ipaddresspool -n metallb-system

# Check the LAN gateway
kubectl get gateway,httproute -A
kubectl get pods,svc -n istio-system -l gateway.networking.k8s.io/gateway-name=lan-gateway

# Test DNS resolution from pod
kubectl run -it --rm debug --image=busybox --restart=Never -- nslookup kubernetes.default

# Check service endpoints
kubectl get endpoints <service-name> -n <namespace>

# View Calico configuration
kubectl get felixconfiguration -o yaml

# Check MetalLB configuration
kubectl get l2advertisement -n metallb-system -o yaml
```

## Future Enhancements

- [x] ~~Configure External-DNS for automatic DNS record creation~~ ✅ Deployed
- [x] ~~Implement NetworkPolicies for namespace isolation~~ ✅ Active
- [x] ~~Deploy Service Mesh~~ ✅ Istio Ambient deployed
- [ ] Set up VPN for secure remote cluster access (Tailscale or WireGuard)
- [ ] Document actual ISP bandwidth and latency baselines
- [x] ~~Create network topology diagram~~ ✅ Mermaid diagrams added to this page
- [ ] Implement egress traffic monitoring
- [ ] Consider IPv6 enablement
- [ ] Waypoint proxies for L7 policies (Istio Ambient)

## References

- **Calico Documentation:** [Calico Docs](https://docs.tigera.io/calico/latest)
- **MetalLB Documentation:** [MetalLB](https://metallb.universe.tf/)
- **Istio Gateway API:** [Istio Gateway API](https://istio.io/latest/docs/tasks/traffic-management/ingress/gateway-api/)
- **UniFi Network:** [UniFi](https://ui.com/)
- **Synology NAS:** 10.0.1.204 (DSM interface)

---

**Last Updated:** 2026-12-19
