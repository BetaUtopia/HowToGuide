Kubernetes 

# Step 1: System Prerequisites & Kernel Modules

```bash
# Disable swap immediately and permanently
sudo swapoff -a
sudo sed -i '/swap.img/ s/^/#/' /etc/fstab

# Load required kernel modules
cat <<EOF | sudo tee /etc/modules-load.d/k8s.conf
overlay
br_netfilter
EOF


sudo modprobe overlay
sudo modprobe br_netfilter

# Configure sysctl networking parameters
cat <<EOF | sudo tee /etc/sysctl.d/k8s.conf
net.bridge.bridge-nf-call-iptables  = 1
net.bridge.bridge-nf-call-ip6tables = 1
net.netfilter.ip_conntrack_max      = 131072
net.ipv4.ip_forward                 = 1
EOF

sudo sysctl --system
```

# Step 2: Install Container Runtime (containerd, runc, & CNI Plugins)

```bash
# 1. Detect system architecture
case "$(uname -m)" in
x86_64) ARCH="amd64" ;;
aarch64|arm64) ARCH="arm64" ;;
*) echo "Unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac

# 2. Fetch latest version tags
CONTAINERD_VERSION=$(curl -s https://api.github.com/repos/containerd/containerd/releases/latest | grep '"tag_name":' | sed -E 's/.*"([^"]+)".*/\1/')
RUNC_VERSION=$(curl -s https://api.github.com/repos/opencontainers/runc/releases/latest | grep '"tag_name":' | sed -E 's/.*"([^"]+)".*/\1/')
CNI_VERSION=$(curl -s https://api.github.com/repos/containernetworking/plugins/releases/latest | grep '"tag_name":' | sed -E 's/.*"([^"]+)".*/\1/')
CONTAINERD_VER_NUM=${CONTAINERD_VERSION#v}

# 3. Download and extract containerd
curl -LO "https://github.com/containerd/containerd/releases/download/${CONTAINERD_VERSION}/containerd-${CONTAINERD_VER_NUM}-linux-${ARCH}.tar.gz"
sudo tar Cxzvf /usr/local "containerd-${CONTAINERD_VER_NUM}-linux-${ARCH}.tar.gz"

# 4. Configure containerd cgroup driver
sudo mkdir -p /etc/containerd
containerd config default | sudo tee /etc/containerd/config.toml > /dev/null
sudo sed -i 's/SystemdCgroup = false/SystemdCgroup = true/' /etc/containerd/config.toml

# 5. Set up containerd systemd service
sudo mkdir -p /usr/local/lib/systemd/system
sudo curl -L https://raw.githubusercontent.com/containerd/containerd/main/containerd.service -o /usr/local/lib/systemd/system/containerd.service
sudo systemctl daemon-reload
sudo systemctl enable --now containerd

# 6. Install runc
curl -LO "https://github.com/opencontainers/runc/releases/download/${RUNC_VERSION}/runc.${ARCH}"
sudo install -m 755 "runc.${ARCH}" /usr/local/sbin/runc

# 7. Install CNI Plugins
sudo mkdir -p /opt/cni/bin
curl -LO "https://github.com/containernetworking/plugins/releases/download/${CNI_VERSION}/cni-plugins-linux-${ARCH}-${CNI_VERSION}.tgz"
sudo tar Cxzvf /opt/cni/bin "cni-plugins-linux-${ARCH}-${CNI_VERSION}.tgz"

# 8. Cleanup local archives
rm -f "containerd-${CONTAINERD_VER_NUM}-linux-${ARCH}.tar.gz" "runc.${ARCH}" "cni-plugins-linux-${ARCH}-${CNI_VERSION}.tgz"
```


# Step 3: Install Kubernetes Components (kubectl, kubeadm, kubelet)
```bash
# 1. Fetch the latest stable Kubernetes version
K8S_STABLE_VERSION=$(curl -L -s https://dl.k8s.io/release/stable.txt)
K8S_MINOR_VERSION=$(echo "$K8S_STABLE_VERSION" | sed -E 's/(v[0-9]+\.[0-9]+)\..*/\1/')

# 2. Install standalone kubectl binary
curl -LO "https://dl.k8s.io/release/${K8S_STABLE_VERSION}/bin/linux/${ARCH}/kubectl"
sudo install -o root -g root -m 0755 kubectl /usr/local/bin/kubectl
rm -f kubectl

# 3. Setup Kubernetes apt repository
sudo apt-get update
sudo apt-get install -y apt-transport-https ca-certificates curl gpg
sudo mkdir -p /etc/apt/keyrings
curl -fsSL "https://pkgs.k8s.io/core:/stable:/${K8S_MINOR_VERSION}/deb/Release.key" | sudo gpg --dearmor -o /etc/apt/keyrings/kubernetes-apt-keyring.gpg
echo "deb [signed-by=/etc/apt/keyrings/kubernetes-apt-keyring.gpg] https://pkgs.k8s.io/core:/stable:/${K8S_MINOR_VERSION}/deb/ /" | sudo tee /etc/apt/sources.list.d/kubernetes.list

# 4. Install kubelet and kubeadm, then hold versions
sudo apt-get update
sudo apt-get install -y kubelet kubeadm
sudo apt-mark hold kubelet kubeadm
sudo systemctl enable --now kubelet
```

# Step 4: Initialize the Control Plane
```bash
# Reset any previous cluster state if applicable
sudo kubeadm reset -f || true

# Initialize control plane
sudo kubeadm init --pod-network-cidr=192.168.0.0/16
```

# Step 5: Configure Local kubeconfig Access file
```bash
mkdir -p $HOME/.kube
sudo cp -i /etc/kubernetes/admin.conf $HOME/.kube/config
sudo chown $(id -u):$(id -g) $HOME/.kube/config
export KUBECONFIG=$HOME/.kube/config
```

# Step 6: Install Calico CNI Network Plugin
```bash
CALICO_VERSION=$(curl -s https://api.github.com/repos/projectcalico/calico/releases/latest | grep '"tag_name":' | sed -E 's/.*"([^"]+)".*/\1/')

# 1. Install Tigera Operator
kubectl create -f https://raw.githubusercontent.com/projectcalico/calico/${CALICO_VERSION}/manifests/tigera-operator.yaml

# 2. Wait for the operator CRDs to become available in the cluster API
echo "Waiting for Calico CRDs to register..."
until kubectl get crd installations.operator.tigera.io &>/dev/null; do
  sleep 3
done

# 3. Download and apply custom resources safely
curl -O https://raw.githubusercontent.com/projectcalico/calico/${CALICO_VERSION}/manifests/custom-resources.yaml
kubectl create -f custom-resources.yaml
```

# Step 7: Configure Single-Node Schedulability
```bash
kubectl taint nodes --all node-role.kubernetes.io/control-plane- 2>/dev/null || true

until kubectl get nodes 2>/dev/null | grep -w "Ready"; do
sleep 5
done
echo "Node is Ready!"
```

# Step 8: Install Helm & Deploy Envoy Gateway
```bash
# 1. Install Helm
curl -fsSL -o get_helm.sh https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-4
chmod 700 get_helm.sh
./get_helm.sh
rm -f get_helm.sh

# 2. Fetch latest Envoy Gateway release version
ENVOY_GATEWAY_VERSION=$(curl -s -H "User-Agent: curl" https://api.github.com/repos/envoyproxy/gateway/releases/latest | grep '"tag_name":' | sed -E 's/.*"([^"]+)".*/\1/')
echo "Deploying Envoy Gateway version: ${ENVOY_GATEWAY_VERSION}"

# 3. Install Envoy Gateway via Helm OCI registry
helm install eg oci://docker.io/envoyproxy/gateway-helm \
--version ${ENVOY_GATEWAY_VERSION} \
--namespace envoy-gateway-system \
--create-namespace \
--kubeconfig $HOME/.kube/config
```

```bash
# 1. Check that your node is Ready
kubectl get nodes

# 2. Check all system and operator pods across namespaces
kubectl get pods -A
```

# NODES ONLY

# Step 1: System Prerequisites & Kernel Modules
```bash
sudo swapoff -a
sudo sed -i '/swap.img/ s/^/#/' /etc/fstab

cat <<EOF | sudo tee /etc/modules-load.d/k8s.conf
overlay
br_netfilter
EOF

sudo modprobe overlay
sudo modprobe br_netfilter

cat <<EOF | sudo tee /etc/sysctl.d/k8s.conf
net.bridge.bridge-nf-call-iptables  = 1
net.bridge.bridge-nf-call-ip6tables = 1
net.netfilter.ip_conntrack_max      = 131072
net.ipv4.ip_forward                 = 1
EOF

sudo sysctl --system
```


# Step 2: Install Containerd, runc, & CNI Plugins

```bash
case "$(uname -m)" in
  x86_64) ARCH="amd64" ;;
  aarch64|arm64) ARCH="arm64" ;;
  *) echo "Unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac

CONTAINERD_VERSION=$(curl -s https://api.github.com/repos/containerd/containerd/releases/latest | grep '"tag_name":' | sed -E 's/.*"([^"]+)".*/\1/')
RUNC_VERSION=$(curl -s https://api.github.com/repos/opencontainers/runc/releases/latest | grep '"tag_name":' | sed -E 's/.*"([^"]+)".*/\1/')
CNI_VERSION=$(curl -s https://api.github.com/repos/containernetworking/plugins/releases/latest | grep '"tag_name":' | sed -E 's/.*"([^"]+)".*/\1/')
CONTAINERD_VER_NUM=${CONTAINERD_VERSION#v}

# Download & extract containerd
curl -LO "https://github.com/containerd/containerd/releases/download/${CONTAINERD_VERSION}/containerd-${CONTAINERD_VER_NUM}-linux-${ARCH}.tar.gz"
sudo tar Cxzvf /usr/local "containerd-${CONTAINERD_VER_NUM}-linux-${ARCH}.tar.gz"

# Configure containerd cgroup driver
sudo mkdir -p /etc/containerd
containerd config default | sudo tee /etc/containerd/config.toml > /dev/null
sudo sed -i 's/SystemdCgroup = false/SystemdCgroup = true/' /etc/containerd/config.toml

# Setup containerd systemd service
sudo mkdir -p /usr/local/lib/systemd/system
sudo curl -L https://raw.githubusercontent.com/containerd/containerd/main/containerd.service -o /usr/local/lib/systemd/system/containerd.service
sudo systemctl daemon-reload
sudo systemctl enable --now containerd

# Install runc & CNI Plugins
curl -LO "https://github.com/opencontainers/runc/releases/download/${RUNC_VERSION}/runc.${ARCH}"
sudo install -m 755 "runc.${ARCH}" /usr/local/sbin/runc

sudo mkdir -p /opt/cni/bin
curl -LO "https://github.com/containernetworking/plugins/releases/download/${CNI_VERSION}/cni-plugins-linux-${ARCH}-${CNI_VERSION}.tgz"
sudo tar Cxzvf /opt/cni/bin "cni-plugins-linux-${ARCH}-${CNI_VERSION}.tgz"

rm -f "containerd-${CONTAINERD_VER_NUM}-linux-${ARCH}.tar.gz" "runc.${ARCH}" "cni-plugins-linux-${ARCH}-${CNI_VERSION}.tgz"
```

# Step 3: Install Kubernetes Binaries (kubelet & kubeadm)
```bash
K8S_STABLE_VERSION=$(curl -L -s https://dl.k8s.io/release/stable.txt)
K8S_MINOR_VERSION=$(echo "$K8S_STABLE_VERSION" | sed -E 's/(v[0-9]+\.[0-9]+)\..*/\1/')

sudo apt-get update
sudo apt-get install -y apt-transport-https ca-certificates curl gpg
sudo mkdir -p /etc/apt/keyrings
curl -fsSL "https://pkgs.k8s.io/core:/stable:/${K8S_MINOR_VERSION}/deb/Release.key" | sudo gpg --dearmor -o /etc/apt/keyrings/kubernetes-apt-keyring.gpg
echo "deb [signed-by=/etc/apt/keyrings/kubernetes-apt-keyring.gpg] https://pkgs.k8s.io/core:/stable:/${K8S_MINOR_VERSION}/deb/ /" | sudo tee /etc/apt/sources.list.d/kubernetes.list

sudo apt-get update
sudo apt-get install -y kubelet kubeadm
sudo apt-mark hold kubelet kubeadm
sudo systemctl enable --now kubelet
```

# Joining Cluster Together


# Master Only
```bash
kubeadm token create --print-join-command
```
# Node Only

```bash
# Use the exact output of `kubeadm token create --print-join-command` from the master
sudo kubeadm join <MASTER_IP>:6443 --token <TOKEN> --discovery-token-ca-cert-hash sha256:<HASH>
```



# Ops Only

# Remove Conflicting/Old Packages

```bash
sudo apt remove $(dpkg --get-selections docker.io docker-compose docker-compose-v2 docker-doc docker-buildx podman-docker containerd runc | cut -f1)
```

## Set Up Docker's Repository

```bash
# Add Docker's official GPG key:
sudo apt update
sudo apt install ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc

# Add the repository to Apt sources:
sudo tee /etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
```

## Install Docker Engine
```bash
sudo apt update
sudo apt install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
```

## Post-Installation Steps
```bash
# Add current user to the docker group (no chmod on the socket — group membership is enough)
sudo usermod -aG docker $USER
# Apply the group membership changes
newgrp docker
```


## Add to docker.json and Each Machine
```bash
sudo tee /etc/docker/daemon.json > /dev/null <<'EOF'
{
  "insecure-registries": ["192.168.86.104:5000"]
}
EOF
sudo systemctl restart docker
```

# On Master Node
1. Get your kubeconfig. On the machine that can reach your cluster:
```bash
  cat ~/.kube/config
```
  Copy the entire output.

2. Add it to Jenkins:
- Manage Jenkins → Credentials → System → Global → Add Credentials
- Kind: Secret file
- Secret file: paste the whole kubeconfig YAML
- ID: kubeconfig  ← must match the pipeline
- Description: K8s cluster for WebApp
- Save

3. Check the server: line in that kubeconfig. What does it say?


# On Ops Server - Get Jenkins Password (one-time initial admin token)
```bash
  docker exec -it jenkins-jenkins-1 cat /var/jenkins_home/secrets/initialAdminPassword
```