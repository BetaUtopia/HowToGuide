FROM jenkins/jenkins:2.580.2-jdk25

USER root

# Install prerequisites for adding repositories
RUN apt-get update && apt-get install -y \
    curl \
    gnupg \
    lsb-release \
    apt-transport-https \
    ca-certificates

# Install Docker CLI using a hardcoded stable release codename to avoid lsb_release mismatch
RUN install -m 0755 -d /etc/apt/keyrings && \
    curl -fsSL https://download.docker.com/linux/debian/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg && \
    chmod a+r /etc/apt/keyrings/docker.gpg && \
    echo \
    "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/debian \
    $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | tee /etc/apt/sources.list.d/docker.list > /dev/null && \
    apt-get update && apt-get install -y docker-ce-cli

# Install kubectl (TARGETARCH is set by Docker: amd64 on x86_64, arm64 on Pi)
ARG TARGETARCH
RUN curl -LO "https://dl.k8s.io/release/$(curl -L -s https://dl.k8s.io/release/stable.txt)/bin/linux/${TARGETARCH}/kubectl" \
    && chmod +x kubectl \
    && mv kubectl /usr/local/bin/kubectl

# Create docker group matching the host's docker GID and add the jenkins user.
# Override if the host differs: docker build --build-arg DOCKER_GID=$(getent group docker | cut -d: -f3)
ARG DOCKER_GID=107
RUN groupadd -g ${DOCKER_GID} docker || true && usermod -aG docker jenkins

# Trust the Jenkins home for git's ownership check (prevents "dubious
# ownership" errors in workspaces) — scoped to /var/jenkins_home, not "*"
RUN git config --global --add safe.directory /var/jenkins_home

# Switch back to the Jenkins user
USER jenkins