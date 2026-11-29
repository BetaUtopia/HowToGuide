# Webapp — Docker + Jenkins CI/CD

A minimal, fully dynamic static website deployment pipeline.

## Structure

```
webapp/
├── web/                  # Static site (served by nginx)
│   ├── index.html        # Main page
│   ├── style.css         # Styles
│   └── app.js            # Client-side JS
├── Dockerfile            # Multi-stage Docker build (metadata injection)
├── docker-compose.yml    # Orchestration — all driven by .env
├── .env.example          # Copy to .env and customise
├── env.deploy            # Runtime env vars pushed to the deploy host
├── Jenkinsfile           # CI/CD pipeline (GitHub → Docker → Deploy)
└── README.md             # This file
```

## Quick Start (local)

```bash
# 1. Configure
cp .env.example .env
# edit .env to taste

# 2. Build & run
docker compose build
docker compose up -d

# 3. Open http://localhost:8080
```

## Jenkins CI/CD

### Prerequisites

1. **Jenkins** with plugins: *Git* (SCM), *Timestamper* (for `timestamps()`),
   *Credentials Binding* (for `sshUserPrivateKey`, docker target only)
2. **Jenkins Credentials**:

   | ID           | Type        | Description                                            |
   |--------------|-------------|--------------------------------------------------------|
   | `kubeconfig` | Secret file | kubeconfig for the k8s deploy target (required)        |
   | `deploy-ssh` | SSH Private | SSH key for the deploy target host (docker target only)|

### Environment Variables (Jenkins job config)

| Variable          | Default         | Description                      |
|-------------------|-----------------|----------------------------------|
| `GITHUB_REPO`     | `myorg/myapp`   | GitHub repo (owner/repo)         |
| `GITHUB_BRANCH`   | `main`          | Branch to build                  |
| `DOCKER_REGISTRY` | `docker.io`     | Container registry URL           |
| `DOCKER_USER`     | `myuser`        | Registry username                |
| `CONTAINER_HOST`  | `deploy-server` | SSH host for deployment          |
| `APP_NAME`        | `webapp`        | Application name                 |

### Pipeline stages

1. **Checkout** — clone the GitHub repo
2. **Build Docker Image** — multi-stage build with injected metadata
3. **Run Tests** — container smoke test (HTTP 200 check)
4. **Push Image** — login & push to registry
5. **Deploy** — SSH to host, pull image, run `docker compose up -d`

### `env.deploy` on the host

Before deploying, keep `env.deploy` in the repo with runtime config:

```env
HOST_PORT=8080
CONTAINER_PORT=80
CONTAINER_ENV=production
DOMAIN=yourdomain.com
```

## Dynamic Design

| What                 | How                                              |
|----------------------|--------------------------------------------------|
| Image name/tag       | `APP_NAME` + `TAG` env vars (no hardcoded name)  |
| Ports                | `HOST_PORT` / `CONTAINER_PORT` in `.env`         |
| Registry             | `DOCKER_REGISTRY` + credentials ID               |
| Build metadata       | Injected at build time via `--build-arg`         |
| Deploy host          | `CONTAINER_HOST` + SSH credential ID             |
| Reverse proxy labels | `DOMAIN` + `APP_NAME` for Traefik routing        |
| Resources            | `CPU_*` / `MEM_*` env vars                       |

Nothing in this project is hardcoded. Every value flows through environment variables, build args, or Jenkins credentials.
