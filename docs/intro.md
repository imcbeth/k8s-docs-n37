---
sidebar_position: 1
---

# Homelab Infrastructure Documentation

Welcome to the comprehensive documentation for my Kubernetes-based homelab infrastructure. This documentation covers everything from initial setup to advanced monitoring and troubleshooting.

## 🏠 What is this Homelab?

This homelab is built around a **5-node Raspberry Pi 5 cluster** running Kubernetes, complete with:

- **High-performance hardware**: Pi 5s with 16GB RAM and NVMe SSDs
- **Enterprise-grade storage**: Synology NAS with iSCSI integration
- **Professional monitoring**: Prometheus, Grafana, and UniFi network monitoring
- **GitOps workflow**: ArgoCD for declarative application management
- **Network infrastructure**: UniFi networking with comprehensive monitoring

## 🎓 Prerequisites & Recommended Skills

### Essential Skills

Before diving into this homelab setup, these foundational skills will be invaluable:

#### 🐧 **Linux System Administration**

- Command line proficiency (bash, file permissions, process management)
- Package management and service configuration
- SSH and remote system management
- Basic troubleshooting and log analysis

#### 🐳 **Containerization & Orchestration**

- **Docker**: Container concepts, Dockerfile creation, image management
- **Kubernetes**: Pods, Services, Deployments, ConfigMaps, Secrets
- **YAML**: Configuration file syntax and structure
- **Container registries**: Image versioning and management

#### 🌐 **Networking Fundamentals**

- TCP/IP, DNS, DHCP concepts
- VLANs and network segmentation
- Port forwarding and firewall rules
- Load balancing and ingress concepts

### Intermediate Skills

#### 🔄 **GitOps & Infrastructure as Code**

- **Git**: Version control, branching, pull requests
- **ArgoCD**: Application deployment and synchronization
- **Terraform**: Infrastructure automation and state management
- **Helm**: Kubernetes package management

#### 📊 **Monitoring & Observability**

- **Prometheus**: Metrics collection and PromQL queries
- **Grafana**: Dashboard creation and data visualization
- **Alert management**: Notification rules and escalation policies
- **Log aggregation**: Centralized logging concepts

#### 💾 **Storage & Data Management**

- **Persistent Volumes**: Kubernetes storage concepts
- **iSCSI**: Network storage protocols
- **Backup strategies**: Data protection and recovery
- **Database administration**: Basic SQL and NoSQL concepts

### 🚀 Getting Started Path

#### **Beginner Track** (2-4 weeks)

1. **Linux Basics**: Set up a virtual machine, practice command line
2. **Docker Fundamentals**: Run containers, build simple images
3. **Git Basics**: Create repositories, make commits, understand workflows
4. **YAML Syntax**: Practice writing configuration files

#### **Intermediate Track** (1-2 months)

1. **Kubernetes Basics**: Deploy applications, understand core concepts
2. **Network Setup**: Configure home networking, understand VLANs
3. **Monitoring Setup**: Install Prometheus and Grafana locally
4. **GitOps Workflow**: Set up ArgoCD, deploy from Git

#### **Advanced Track** (Ongoing)

1. **Production Practices**: Security, backup strategies, high availability
2. **Custom Applications**: Deploy your own services and databases
3. **Advanced Networking**: Complex routing, security policies
4. **Automation**: Infrastructure as Code, CI/CD pipelines

## 📚 Learning Resources

### 🎯 **Recommended Starting Points**

- **Kubernetes**: [Official Kubernetes Tutorial](https://kubernetes.io/docs/tutorials/)
- **Docker**: [Docker Get Started Guide](https://docs.docker.com/get-started/)
- **Prometheus**: [Prometheus Getting Started](https://prometheus.io/docs/prometheus/latest/getting_started/)
- **ArgoCD**: [ArgoCD Getting Started Guide](https://argo-cd.readthedocs.io/en/stable/getting_started/)

### 🏠 **Homelab-Specific Resources**

- **Raspberry Pi Clusters**: Hardware setup and clustering guides
- **UniFi Networking**: Network design and monitoring setup
- **Synology NAS**: iSCSI configuration and integration
- **GitOps Practices**: Repository structure and workflow design

## 📁 Project Structure

This homelab infrastructure is organized across multiple repositories:

### 🏠 [homelab](https://github.com/imcbeth/homelab)

The main repository containing:

- **Kubernetes Manifests**: All application deployments and configurations
- **ArgoCD Applications**: GitOps workflow definitions
- **Secrets Management**: SealedSecrets for GitOps-compatible encrypted secrets
- **Scripts**: Validation and maintenance utilities
- **Hardware Documentation**: Network topology and hardware specifications

### 📚 [k8s-docs-n37](https://github.com/imcbeth/k8s-docs-n37)

This documentation site built with Docusaurus:

- **Comprehensive Guides**: Step-by-step setup and configuration instructions
- **Troubleshooting**: Common issues and solutions
- **Architecture Documentation**: System design and component relationships
- **Best Practices**: Lessons learned and recommended approaches

### 🌐 [unifi-tf-generator](https://github.com/imcbeth/unifi-tf-generator)

Terraform automation for UniFi network management:

- **Infrastructure as Code**: Network configuration through Terraform
- **Automated Imports**: Scripts to import existing UniFi configurations
- **Resource Management**: Networks, firewall rules, port forwarding, and more
- **Version Control**: Track and manage network infrastructure changes

## 🚀 Quick Start

If you're new to this setup, start here:

1. **[Hardware Overview](getting-started/hardware)** - Learn about the physical infrastructure
2. **[Prerequisites](getting-started/prerequisites)** - Software and network requirements
3. **[Kubernetes Installation](kubernetes/installation)** - Step-by-step cluster setup

## 📊 Recent Infrastructure Updates

*Checked against the running cluster on 2026-12-30. Newest first. Older entries, back to December 2025, are in [Infrastructure History](operations/infrastructure-history).*

### Renovate Batch, flink-demo 2.0.2 and a Registry Timeout (late December 2026)

- **Renovate batch of 8** (2026-12-29): kube-prometheus-stack 96.11.2 (Grafana 13.4.1), Loki 7.8.0, Argo CD v3.6.7, Argo Workflows v4.1.8, Argo Events v1.9.14, VPA 5.2.3, uptime-kuma chart 4.3.0, Kaniko v1.29.4. Every chart was rendered old against new before merge: only labels and image tags changed
- **flink-demo 2.0.2**: rebuilt with `apt-get upgrade` to clear 29 critical CVEs in `linux-libc-dev` (kernel headers); 0 critical now. See [Flink](applications/flink)
- **Zot `writeTimeout` 60s → 10m**: zot defaults to a 60-second deadline for writing a whole response, which cut off Trivy's slower pulls of large layers, so flink-demo had never been reliably scanned. See [Zot](applications/zot)
- **Memory right-sized from RSS, not working set**: Prometheus 1536Mi request / 3Gi limit under its own Gatekeeper constraint, Argo CD controller down to 1 replica. See [VPA](applications/vpa)

### Kubernetes 1.37, Kafka 4.3 and Renovate Weekends (December 2026)

- **Kubernetes 1.36.3 → 1.37.3** across all five nodes with kubeadm on 2026-12-05. One incident: the Tigera operator restarted mid-upgrade and switched Calico to v3 CRD mode on three nodes; recovered the same day. See [Cluster Configuration](kubernetes/cluster-configuration#tigera-operator-start-up-race)
- **Kafka 4.2.2 → 4.3.2, then Strimzi 1.3.1 → 1.4.0** (2026-12-19): Strimzi 1.4 no longer supports Kafka 4.2, so the broker moved first. The metadata version is now 4.3-IV0, which cannot be downgraded. See [Kafka](applications/kafka)
- **kube-prometheus-stack 94.2.2 → 96.9.0**: Grafana 13.4.0, Prometheus v3.17.0, operator v0.96.0. Alertmanager stays pinned to v0.35.1. See [kube-prometheus-stack](applications/kube-prometheus-stack)
- **Istio 1.31.4 → 1.31.6**, **cert-manager v1.22.0**, **Argo CD v3.6.6** (chart 10.20.12), **Gatekeeper v3.24.0**, **Chaos Mesh 2.8.10**, **Velero 1.18.5** (1.19 still held)
- **Argo CD repo-server memory 512Mi → 1Gi** after an out-of-memory kill during an upgrade left a stale git lock that kept 29 apps at sync `Unknown`
- **Alloy keeps its log positions on the node** (`/var/lib/alloy`), so a rollout no longer re-reads every pod log. See [Loki](applications/loki)
- **No more `:latest` kubectl image**: the compliance reporter, the flink-demo setup hook and the Argo health-check and backup-validation workflows use the pinned `alpine/k8s:1.37.4` instead of `bitnami/kubectl:latest`
- **Kaniko** moved to the maintained `osscontainertools` fork after the upstream project was archived
- **Back to baseline**: 38/38 applications Synced and Healthy

## 🛠️ Key Features

- **GitOps Workflow**: All configurations managed through Git and ArgoCD
- **High Availability**: Multi-node cluster with persistent storage
- **Comprehensive Monitoring**: Infrastructure, application, and network metrics
- **Professional Networking**: UniFi-based network infrastructure
- **Automated Deployments**: Self-healing applications with ArgoCD
- **Enterprise Storage**: Synology NAS integration for persistent data

## 🤝 Getting Involved

### Exploring the Codebase

- Browse the [homelab repository](https://github.com/imcbeth/homelab) for Kubernetes manifests and configurations
- Check out the [unifi-tf-generator](https://github.com/imcbeth/unifi-tf-generator) for network automation examples
- Contribute to this documentation by submitting PRs to [k8s-docs-n37](https://github.com/imcbeth/k8s-docs-n37)

### Local Development

- **Documentation**: Clone this repository and run `npm start` for local development
- **Manifests**: Use the validation scripts in the homelab repo to test changes
- **Network Config**: Use the Terraform generator to manage UniFi infrastructure

### 📋 What's Next?

Ready to dive deeper? Here are some recommended paths:

- **Infrastructure Admins**: Start with [Kubernetes Installation](kubernetes/installation) and [ArgoCD Setup](applications/argocd)
- **Monitoring Enthusiasts**: Jump to [Monitoring Overview](monitoring/overview) and explore [Grafana Dashboards](monitoring/grafana-dashboards)
- **Network Engineers**: Explore [Networking Overview](networking/overview) and [Terraform Automation](networking/terraform)
- **Storage Administrators**: Learn about [Synology CSI](storage/synology-csi) and persistent volume management
