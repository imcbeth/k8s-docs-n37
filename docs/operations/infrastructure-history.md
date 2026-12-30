---
sidebar_position: 5
title: "Infrastructure History"
description: "Every notable change to the cluster since December 2025, newest first: upgrades, migrations, incidents and the features they added"
---

# Infrastructure History

The full record behind the intro page's "Recent Infrastructure Updates". The intro keeps only the latest month; older entries move here. Entries were checked against the running cluster when written and are not revised afterwards, so the version numbers are the ones current at the time.

## Renovate Batch, flink-demo 2.0.2 and a Registry Timeout (late December 2026)

- **Renovate batch of 8** (2026-12-29): kube-prometheus-stack 96.11.2 (Grafana 13.4.1), Loki 7.8.0, Argo CD v3.6.7, Argo Workflows v4.1.8, Argo Events v1.9.14, VPA 5.2.3, uptime-kuma chart 4.3.0, Kaniko v1.29.4. Every chart was rendered old against new before merge: only labels and image tags changed
- **flink-demo 2.0.2**: rebuilt with `apt-get upgrade` to clear 29 critical CVEs in `linux-libc-dev` (kernel headers); 0 critical now. See [Flink](../applications/flink)
- **Zot `writeTimeout` 60s → 10m**: zot defaults to a 60-second deadline for writing a whole response, which cut off Trivy's slower pulls of large layers, so flink-demo had never been reliably scanned. See [Zot](../applications/zot)
- **Memory right-sized from RSS, not working set**: Prometheus 1536Mi request / 3Gi limit under its own Gatekeeper constraint, Argo CD controller down to 1 replica. See [VPA](../applications/vpa)

## Kubernetes 1.37, Kafka 4.3 and Renovate Weekends (December 2026)

- **Kubernetes 1.36.3 → 1.37.3** across all five nodes with kubeadm on 2026-12-05. One incident: the Tigera operator restarted mid-upgrade and switched Calico to v3 CRD mode on three nodes; recovered the same day. See [Cluster Configuration](../kubernetes/cluster-configuration#tigera-operator-start-up-race)
- **Kafka 4.2.2 → 4.3.2, then Strimzi 1.3.1 → 1.4.0** (2026-12-19): Strimzi 1.4 no longer supports Kafka 4.2, so the broker moved first. The metadata version is now 4.3-IV0, which cannot be downgraded. See [Kafka](../applications/kafka)
- **kube-prometheus-stack 94.2.2 → 96.9.0**: Grafana 13.4.0, Prometheus v3.17.0, operator v0.96.0. Alertmanager stays pinned to v0.35.1. See [kube-prometheus-stack](../applications/kube-prometheus-stack)
- **Istio 1.31.4 → 1.31.6**, **cert-manager v1.22.0**, **Argo CD v3.6.6** (chart 10.20.12), **Gatekeeper v3.24.0**, **Chaos Mesh 2.8.10**, **Velero 1.18.5** (1.19 still held)
- **Argo CD repo-server memory 512Mi → 1Gi** after an out-of-memory kill during an upgrade left a stale git lock that kept 29 apps at sync `Unknown`
- **Alloy keeps its log positions on the node** (`/var/lib/alloy`), so a rollout no longer re-reads every pod log. See [Loki](../applications/loki)
- **No more `:latest` kubectl image**: the compliance reporter, the flink-demo setup hook and the Argo health-check and backup-validation workflows use the pinned `alpine/k8s:1.37.4` instead of `bitnami/kubectl:latest`
- **Kaniko** moved to the maintained `osscontainertools` fork after the upstream project was archived
- **Back to baseline**: 38/38 applications Synced and Healthy

## kube-prometheus-stack 94 and Argo CD 3.6.3 (November 2026)

- **kube-prometheus-stack 93.11.1 → 94.2.2**: the bundled node-exporter chart 6.0 moved its default filesystem flags into a new `defaultArgs` list. Our values had copies of those flags, which would have passed each one twice and stopped node-exporter from starting; removed before the upgrade, so node-exporter did not even restart. See [kube-prometheus-stack](../applications/kube-prometheus-stack)
- **Argo CD chart 10.20.0** (Argo CD v3.6.3): repo-server and Redis no longer mount a service-account token
- **Velero 1.19 held**: the chart does not ship 1.19's CRDs yet, and the AWS plugin is pinned for Backblaze B2. See [Velero](../applications/velero)

## Istio 1.31 and Calico 3.33 (November 2026)

- **Istio 1.30.8 → 1.31.4** ahead of 1.30's end of life (2026-12-16): charts now from `blob.istio.io`, images from `docker.io/istio`. See [Istio](../applications/istio)
- **Calico 3.31.7 → 3.33.1** (tigera-operator v1.44.1) the same day, after Istio ran clean: Typha held through the calico-node roll so BGP routes were never withdrawn cluster-wide. The new operator adds a `calico-system` policy tier; see [Network Policies](../security/network-policies)
- **Renovate batch**: Argo CD chart 10.18.4, Argo Workflows 2.0.19, kube-prometheus-stack 93.11.1, Alertmanager v0.35.1, Chaos Mesh 2.8.9 (its new default image registry was blocked by Gatekeeper; pinned back to ghcr.io), CSI sidecars and external-snapshotter v8.7.1
- **Back to baseline**: 38/38 applications Synced and Healthy, 108/108 Prometheus targets up

## NAS Patch and Node OS Updates (November 2026)

- **Full shutdown for the Synology DSM update**, using the documented [shutdown and startup procedure](../kubernetes/cluster-maintenance)
- **Node OS**: Ubuntu packages applied on all five nodes during the window; every node now runs kernel `6.8.0-1068-raspi`, with the Kubernetes packages held
- **Back to baseline**: 38/38 applications Synced and Healthy, 108/108 Prometheus targets up

## Images Scanned Before They Ship (November 2026)

- **Image gate**: in-cluster builds (Kaniko in [Argo Workflows](../applications/argo-workflows)) push only the commit tag; a Trivy scan against the in-cluster Trivy server must pass (no fixable CRITICAL) before `:latest` moves and the deploy runs
- **Covers**: the lifeonabike.ca site, its publishing agent, and the flink-demo image
- **Alerting**: the CVE-increase alerts now count each running image once, so one image reported by several pods no longer inflates the total

## Flink 2.2 and Kafka 4.2.2 (November 2026)

- **[Flink](../applications/flink)**: flink-demo moved from Flink 1.20 to **2.2.1** on Java 17.0.21, because PyFlink 1.20 pinned a vulnerable pyarrow; verified end to end (CSV → Kafka → S3)
- **[Kafka](../applications/kafka)**: Strimzi-managed cluster upgraded to **4.2.2** (broker Java 21.0.13.1)

## LAN Gateway Replaces ingress-nginx (November 2026)

- **ingress-nginx retired upstream and removed** on 2026-11-15
- **[LAN gateway](../applications/lan-gateway)**: an Istio Gateway API gateway on `10.0.10.11` serves ten LAN hosts (Argo CD, Grafana, Argo Workflows, Falco, Flink, LocalStack, the registry, status, oauth and lifeonabike.ca), plus an HTTP → HTTPS redirect
- **Sign-in**: GitHub sign-in through [oauth2-proxy](../applications/oauth2-proxy) as Istio forward-auth

## Mesh Traffic Allow-Lists (November 2026)

- **HBONE restricted**: each namespace's NetworkPolicy used to admit Istio's HBONE port (15008) from anywhere, which let any meshed pod reach any port; each now lists the namespaces that may connect
- **AuthorizationPolicies** narrow it further to service accounts and ports where needed (for example, build pods → Trivy server)

## lifeonabike.ca Publishing Agent (November 2026)

- **[lifeonabike](../applications/lifeonabike)**: a Go agent watches Strava for new rides, collects photos from an inbox share on the NAS, and opens pull requests on the site's repository
- **SRE checks**: it also watches the public site and posts alerts straight to Alertmanager

## Kubernetes 1.36 (July 2026)

- **Upgraded 1.35.0 → 1.36.3** across all five nodes with kubeadm

## Platform Additions (March–June 2026)

- **Logs and traces**: Grafana Alloy replaced Promtail; [Tempo](../applications/tempo) for tracing
- **Registry**: [Zot](../applications/zot) OCI registry and pull-through cache (`registry.k8s.n37.ca`)
- **Event-driven builds**: [Argo Events](../applications/argo-events) and [Argo Workflows](../applications/argo-workflows) build and deploy on push
- **Streaming**: Strimzi [Kafka](../applications/kafka), the Flink Kubernetes Operator and [LocalStack](../applications/localstack) (S3)
- **Status and resilience**: [Uptime Kuma](../applications/uptime-kuma) and [Chaos Mesh](../applications/chaos-mesh)

## CNI Migration to Tigera Operator (January 2026)

- **Tigera Operator**: Migrated Calico CNI from manifest-based to operator-managed
- **Namespace**: `calico-system` (previously `kube-system`)
- **Version**: Calico v3.33.1 via Tigera Operator (tigera/operator v1.44.1)
- **Typha**: Deployed with topology spread constraints across all nodes
- **ArgoCD Managed**: Sync-wave -100 for foundational infrastructure

## Service Mesh (since January 2026)

- **Istio Ambient Mode**: Sidecar-less service mesh for zero-trust networking
- **Version**: Istio 1.31.6 (1.31.4 on 2026-11-28, 1.31.6 on 2026-12-19)
- **Components**: istiod, ztunnel (DaemonSet), istio-cni
- **mTLS**: Automatic L4 encryption between services
- **11 Namespaces in Mesh**: argo-events, argo-workflows, default, flink-demo, flink-operator, kafka, localstack, loki, strimzi-system, trivy-system, unipoller
- **Resource Savings**: ~90% reduction vs traditional sidecar injection

## Runtime Security (since January 2026)

- **Falco 0.45.2**: eBPF-based runtime threat detection on all nodes
- **Custom Rules**: Tuned for homelab to reduce false positives
- **Falcosidekick UI**: Web interface for alert visualization
- **Integration**: Prometheus metrics and alerting

## Backup Strategy (since January 2026)

- **Velero with Backblaze B2**: Production backup storage with 11 nines durability
- **Daily ArgoCD Backup**: 01:30 UTC, 30-day retention
- **Daily Critical PVC Backup**: 02:00 UTC, 30-day retention (default, loki, trivy-system, uptime-kuma, zot, lifeonabike)
- **Weekly Cluster Backup**: 03:00 UTC Sunday, 90-day retention
- **CSI Snapshots**: Native Synology NAS snapshots via snapshot-controller (the NFS photo inbox cannot be CSI-snapshotted; see [Velero](../applications/velero))
- **Verified**: 73/73 retained backups Completed, and a restore validator tests restores on a schedule

## Security Scanning (since January 2026)

- **Trivy Operator**: Continuous container vulnerability scanning (122 VulnerabilityReports)
- **Vulnerability Reduction**: 81% reduction in CRITICAL (53 → 10) in the January remediation
- **Compliance Reports**: CIS Kubernetes Benchmark, NSA Hardening Guidance, Pod Security Standards (baseline and restricted), summarised weekly to Alertmanager
- **PrometheusRule Alerts**: Critical vulnerability notifications via AlertManager

## Secrets Management (since January 2026)

- **Sealed Secrets**: Migrated from git-crypt to Bitnami Sealed Secrets
- **GitOps-Compatible**: All secrets stored as encrypted SealedSecrets in Git
- **Automatic Decryption**: Sealed Secrets controller decrypts at runtime
- **21 SealedSecrets** across 12 namespaces
- **Full GitOps**: No manual `kubectl apply` for secrets (except bootstrap)

## GitOps Migration (December 2025)

- **ArgoCD Management**: Migrated UniFi Poller and kube-prometheus-stack to GitOps
- **Automated Deployments**: All applications self-heal and auto-sync from git
- **Resource Optimization**: Added CPU/memory limits for Pi cluster stability
- **Container Pinning**: Images pinned to specific versions; the last `:latest` image (`bitnami/kubectl` in maintenance jobs) was replaced in December 2026
- **Namespace Organization**: Dedicated namespaces for better isolation

## Storage Infrastructure

- **Synology CSI Driver**: Persistent storage over iSCSI (10 PVCs), plus one static NFS volume for the lifeonabike photo inbox
- **Storage Classes**: `synology-iscsi-retain` for critical data, `synology-iscsi-delete` for rebuildable data
- **Prometheus Persistence**: 50Gi volume preserving months of metrics history

## Network Migration to UniFi

- **UniFi Network Stack**: Complete migration from consumer networking
- **Network Monitoring**: UniFi Poller v2.38.0 with dedicated namespace
- **Performance Monitoring**: 20-second metrics collection intervals
- **Comprehensive Metrics**: Device health, client connections, bandwidth tracking

## Automated Dependency Updates (since January 2026)

- **Renovate GitHub App**: Automated Helm chart and Docker image updates
- **Grouped Updates**: ArgoCD, monitoring, networking, security, backup tools
- **Weekend Schedule**: Sat/Sun 6am-9pm to minimize disruption
- **PR Workflow**: All updates go through PR review before merging

## Ingress Hardening (February 2026, since retired)

- **Helm Migration**: ingress-nginx moved to an ArgoCD-managed Helm chart, with security headers, TLSv1.2+ and HSTS
- **Retired**: replaced by the Istio LAN gateway on 2026-11-15 (see above)

## Admission Control (since February 2026)

- **OPA Gatekeeper**: Kubernetes admission control policy engine (v3.24.0)
- **5 Policies in Deny Mode**: Resource limits, allowed repos, required labels, block NodePort, container limits
- **Exclusions per Policy**: Each constraint excludes only the namespaces it must (for example, system and operator namespaces whose pods it cannot change)
- **0 Violations**: Across all five constraints and 38 ArgoCD applications
- **Monitoring**: PodMonitor + Grafana dashboard for constraint violations

## Network Policies (since January 2026)

- **Namespace Isolation**: 28 of 34 namespaces have Kubernetes NetworkPolicies (the rest are `kube-node-lease`, `kube-public`, three test or staging namespaces, and `calico-system`, which since Calico 3.33 is covered by the operator's own Calico policy tier instead)
- **Allow-List Approach**: Default-deny with explicit allow rules, ingress and egress
- **Monitoring Preserved**: Prometheus metrics scraping allowed across all policies
- **GitOps Managed**: ArgoCD Application at sync-wave -40

## Monitoring Stack

- **kube-prometheus-stack 96.9.0**: Fully GitOps-managed via ArgoCD
- **Grafana Dashboards**: 53 dashboard ConfigMaps provisioned from git
- **Alert Management**: 54 PrometheusRule resources for infrastructure and application alerts
- **Multi-Source Deployment**: Helm chart + custom values managed in git
- **38 ArgoCD Applications**: All Synced & Healthy
