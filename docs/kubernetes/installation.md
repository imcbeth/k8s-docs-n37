---
sidebar_position: 1
title: "Kubernetes Installation"
description: "Complete guide to setting up Kubernetes on Raspberry Pi cluster"
---

# Setup Kubernetes Cluster on Raspberry Pi

___

# (Master and Node)

___

## Update Firmware

```bash
sudo apt update && sudo apt full-upgrade -y
sudo rpi-eeprom-update -a
```

```bash
sudo reboot
```

If you want to override how much cooling is done on the Pi

```bash
echo 2 | sudo tee /sys/class/thermal/cooling_device0/cur_state
```

# Kubernetes Prerequisites

___

## Update and Install Packages

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y apt-transport-https ca-certificates curl net-tools gnupg
sudo apt-get update
```

## Enable IPv4 packet forwarding

### sysctl params required by setup, params persist across reboots

```bash
cat <<EOF | sudo tee /etc/sysctl.d/k8s.conf
net.ipv4.ip_forward = 1
EOF
```

### Apply sysctl params without reboot

```bash
sudo sysctl --system
```

## Block the SCTP kernel module

Nothing in this cluster uses SCTP. Its kernel module has an unpatched
use-after-free (present since Linux 4.15), and the
[nginx2root](https://nginx2root.com/) chain uses it to get from an nginx worker
to root on the host. Any unprivileged `socket()` call can autoload the module, so
`blacklist sctp` is not enough; make loading fail instead. Applied to all five
nodes on 2026-11-18.

```bash
cat <<EOF | sudo tee /etc/modprobe.d/disable-sctp.conf
# Block the SCTP module (nginx2root, 2026-11-18). Remove to re-enable.
install sctp /bin/false
EOF
```

Check it (no reboot needed):

```bash
# Expect "[Errno 93] Protocol not supported", and no sctp in lsmod
python3 -c 'import socket; socket.socket(socket.AF_INET, socket.SOCK_STREAM, 132)'
lsmod | grep '^sctp'
```

Conntrack and IPVS SCTP support is built into the kernel (`CONFIG_NF_CT_PROTO_SCTP=y`,
`CONFIG_IP_VS_PROTO_SCTP=y`) and does not need this module. If a workload ever
needs SCTP (a Service with `protocol: SCTP`), delete the file.

## Install runc

```bash
curl -LO https://github.com/opencontainers/runc/releases/download/v1.4.0/runc.arm64
chmod +x runc.arm64
sudo mv runc.arm64 /usr/local/sbin/runc
runc --version
```

## Install CNI

```bash
curl -LO https://github.com/containernetworking/plugins/releases/download/v1.9.0/cni-plugins-linux-arm64-v1.9.0.tgz
sudo mkdir -p /opt/cni/bin
sudo tar -C /opt/cni/bin -xzf cni-plugins-linux-arm64-v1.9.0.tgz
ls /opt/cni/bin
rm cni-plugins-linux-arm64-v1.9.0.tgz
```

Use the `arm64` tarball: the `arm` one is 32-bit and will not run on the Pi 5's 64-bit OS. Calico and istio-cni add their own plugins to this directory later.

```

## Install containerd

```bash
curl -LO https://github.com/containerd/containerd/releases/download/v2.2.1/containerd-2.2.1-linux-arm64.tar.gz
tar -xvzf containerd-2.2.1-linux-arm64.tar.gz
sudo mv bin/* /usr/local/bin/
containerd --version
rm containerd-2.2.1-linux-arm64.tar.gz
rm -rf bin
```

## Install containerd Service (systemd file)

```bash
sudo curl -o /etc/systemd/system/containerd.service https://raw.githubusercontent.com/containerd/containerd/main/containerd.service
sudo systemctl daemon-reload
sudo systemctl enable --now containerd
```

The nodes run containerd with its built-in defaults (there is no `/etc/containerd/config.toml`). kubeadm configures the kubelet with `cgroupDriver: systemd`.

### Install Firewall

```bash
sudo apt update
sudo apt install ufw -y
```

### Firewall (Master ONLY)

```bash
sudo ufw allow 22/tcp
sudo ufw allow 8443/tcp
sudo ufw allow 80/tcp
sudo ufw allow 6443/tcp       # Kubernetes API server
sudo ufw allow 2379:2380/tcp  # etcd server client API
sudo ufw allow 10250/tcp      # Kubelet API
sudo ufw allow 10259/tcp      # kube-scheduler
sudo ufw allow 10257/tcp      # kube-controller-manager
sudo ufw allow 5000/tcp       # legacy: old in-cluster Docker registry (now zot behind the LAN gateway)
sudo ufw allow 30001/tcp      # legacy: old registry NodePort
sudo ufw allow 179/tcp        # Calico BGP
sudo ufw allow 4789/udp       # Calico VXLAN
sudo ufw allow 5473/tcp       # Calico Typha
sudo ufw allow 7946/tcp       # MetalLB speaker memberlist
sudo ufw allow 15021/tcp      # Istio ztunnel health
sudo ufw allow from 10.0.10.0/24 to any port 9120 proto tcp comment 'metallb speaker metrics'
```

### Firewall (Node ONLY)

```bash
sudo ufw allow 22/tcp
sudo ufw allow 10250/tcp        # Kubelet API
sudo ufw allow 10256/tcp        # kube-proxy
sudo ufw allow 30000:32767/tcp  # NodePort Services
sudo ufw allow 179/tcp          # Calico BGP
sudo ufw allow 4789/udp         # Calico VXLAN
sudo ufw allow 2379:2380/tcp
sudo ufw allow 5473/tcp         # Calico Typha
sudo ufw allow 7946/tcp         # MetalLB speaker memberlist
sudo ufw allow 15021/tcp        # Istio ztunnel health
sudo ufw allow from 10.0.10.0/24 to any port 9120 proto tcp comment 'metallb speaker metrics'
```

These lists match `sudo ufw status` on the nodes as of 2026-12-19. The two legacy registry rules on the control plane are no longer needed by anything; a new install can skip them. The
default policy is deny incoming, allow outgoing, deny routed.

:::warning hostNetwork ports need a ufw rule, not just a NetworkPolicy

ufw filters traffic arriving at the **node's** IP. Pods that run with
`hostNetwork: true` (MetalLB speakers, kubelet, kube-proxy) listen on that IP,
so anything that reaches them from another node — Prometheus scrapes included —
must be allowed here as well. A NetworkPolicy alone is not enough, and the
failure is easy to misread: scrapes of the host on the **same** node as
Prometheus succeed, because that traffic never crosses ufw, while every other
node times out.

This is how MetalLB speaker metrics (9120) were found on 2026-11-15: 1 of 5
speakers up, the other 4 failing with `TLS handshake timeout`.

Scope rules of this kind to the **node subnet** (`10.0.10.0/24`), not the pod
CIDR. The Calico IP pool has `natOutgoing: true`, so a packet from a pod to an
address outside the pool — which includes every node IP — is masqueraded to
the sending node's IP before it leaves. The receiving node's ufw therefore
sees `10.0.10.x` as the source, never `192.168.x.x`; a rule written for
`192.168.0.0/16` matches nothing (confirmed with `tcpdump` on node02: the
scrape SYN arrived from `10.0.10.220`, node04, where Prometheus runs).

:::

```bash
sudo ufw enable
```

## Disable Swap

The kubelet expects swap to be off. Ubuntu's Raspberry Pi image has none by default; check, and if `swapon --show` prints anything, turn it off and remove its line from `/etc/fstab`:

```bash
swapon --show
sudo swapoff -a
sudo nano /etc/fstab
```

## Install kubectl

```bash
curl -LO "https://dl.k8s.io/release/$(curl -L -s https://dl.k8s.io/release/stable.txt)/bin/linux/arm64/kubectl"
curl -LO "https://dl.k8s.io/release/$(curl -L -s https://dl.k8s.io/release/stable.txt)/bin/linux/arm64/kubectl.sha256"
echo "$(cat kubectl.sha256)  kubectl" | sha256sum --check
```

## kubectl

```bash
sudo install -o root -g root -m 0755 kubectl /usr/local/bin/kubectl
rm kubectl
rm kubectl.sha256
```

```bash
kubectl version --client
kubectl version --client --output=yaml
```

```bash
sudo mkdir -p -m 755 /etc/apt/keyrings
curl -fsSL https://pkgs.k8s.io/core:/stable:/v1.37/deb/Release.key | sudo gpg --dearmor -o /etc/apt/keyrings/kubernetes-apt-keyring.gpg
sudo chmod 644 /etc/apt/keyrings/kubernetes-apt-keyring.gpg
```

This overwrites any existing configuration in /etc/apt/sources.list.d/kubernetes.list

```bash
echo 'deb [signed-by=/etc/apt/keyrings/kubernetes-apt-keyring.gpg] https://pkgs.k8s.io/core:/stable:/v1.37/deb/ /' | sudo tee /etc/apt/sources.list.d/kubernetes.list
sudo chmod 644 /etc/apt/sources.list.d/kubernetes.list
```

Install the packages and hold them, so a routine `apt upgrade` cannot move the cluster to a new version (upgrades go through kubeadm; see [Cluster Configuration](./cluster-configuration.md#kubernetes-upgrade-procedure)):

```bash
sudo apt-get update
sudo apt-get install -y kubelet kubeadm kubectl
sudo apt-mark hold kubelet kubeadm kubectl
```

# Install K8s Kubernetes

```bash
sudo systemctl enable --now kubelet
```

```bash
sudo reboot
```

```bash
sudo kubeadm config images pull
```

## Initializing your control-plane (Master Only) - Please update your IP address here

```bash
sudo kubeadm init --control-plane-endpoint=10.0.10.214:6443 --cri-socket=unix:///var/run/containerd/containerd.sock
```

 (Master Only)

```bash
sudo chown $USER:$USER /etc/kubernetes/admin.conf
```

 (Master Only)

```bash
mkdir -p $HOME/.kube
sudo cp -i /etc/kubernetes/admin.conf $HOME/.kube/config
sudo chown $(id -u):$(id -g) $HOME/.kube/config
export KUBECONFIG=/etc/kubernetes/admin.conf
```

 (Master Only)

```bash
kubectl get nodes
kubectl cluster-info
```

## Install Calico

Calico runs through the Tigera operator. On a new cluster, apply the homelab repo's `manifests/base/tigera-operator` kustomization once by hand (the operator manifest for Calico v3.33.1, the `Installation` CR with pod CIDR `192.168.0.0/16`, BGP and `IPIPCrossSubnet`, and the Calico API server). When Argo CD is installed it adopts the same kustomization as the `tigera-operator` Application at sync-wave -100.

```bash
# From a checkout of the homelab repo
kubectl create -k manifests/base/tigera-operator
kubectl get tigerastatus   # wait for calico, apiserver Available
```

Use `create`, not `apply`: the operator's CRDs are too large for client-side apply annotations.

Leave the control plane's `node-role.kubernetes.io/control-plane:NoSchedule` taint in place. In this cluster only DaemonSets (Calico, ztunnel, Falco, Alloy, node-exporter and the like) run there; every other workload goes to the four workers.

Do not apply the old manifest-based `calico.yaml` as well; the cluster moved off it in January 2026 and the two conflict.

## End of Node (Master Only)

___

### Check all Pods

```bash
watch kubectl get pods --all-namespaces
```

wait for all to be running

### Get Detailed Pod Information

```bash
kubectl describe pod <pod-name> -n <namespace>
kubectl describe pod kube-apiserver-control-plane -n kube-system
kubectl get nodes -o wide
```

## Install Helm

```bash
curl -fsSL -o get_helm.sh https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-4
chmod 700 get_helm.sh
./get_helm.sh
helm version
```

## Install Ingress

___

The cluster was originally installed with ingress-nginx (`kubectl apply` of the upstream `deploy.yaml`). That controller has since been retired. Today, ingress is the [LAN gateway](../applications/lan-gateway.md), a Gateway API `Gateway` that istiod programs. ArgoCD deploys it as the `istio-gateway` Application once Istio is installed; nothing is applied by hand.

___

**Last Updated:** 2026-12-19
