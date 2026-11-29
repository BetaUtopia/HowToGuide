# Configuration Guide — WebApp CI/CD + Local Docker Registry

Everything needed to get this project working end-to-end: a static site pushed
to a **local Docker registry** by **Jenkins**, then deployed to the **Raspberry
Pi k8s cluster** (or to a single Docker host, legacy target).

```
 GitHub repo ──poll/SSH──▶ Jenkins (192.168.86.104:8080)
                             │ docker build + smoke test
                             │ docker push (plain HTTP, anonymous)
                             ▼
                    Registry 192.168.86.104:5000  ◀── browser UI via CORS proxy :5001
                             │ kubectl apply (image pull)
                             ▼
              k8s cluster: master .100, workers .101–.103
                             │
                             ▼
              Service webapp/webapp — NodePort 30080 on every node
                             │
                             ▼
              http://192.168.86.100:30080  (or .101–.103:30080)
```

## Hosts and ports

| Host | Role | Ports |
|---|---|---|
| `192.168.86.104` | CI/CD server (Docker host) | Jenkins `:8080` · registry API `:5000` · CORS proxy `:5001` · registry UI `:80` |
| `192.168.86.100` | k8s master (etcd, apiserver) | app on NodePort `:30080` (with all nodes) |
| `192.168.86.101`–`.103` | k8s worker nodes | app on NodePort `:30080` (with all nodes) |

Credentials (SSH, Jenkins admin) live in the gitignored `.env` in this repo —
keep it there, never commit it.

### Webapp ports (k8s target)

| Port | Current value | What it is | Set in |
|---|---|---|---|
| **80** | `CONTAINER_PORT` | *Internal* — nginx inside the container | `env.deploy` → `k8s/deployment.yaml` (`containerPort: ${CONTAINER_PORT}`); `Dockerfile` default `NGINX_PORT=80` |
| **9999** | `EXPOSE_PORT` | k8s Service port (what `port-forward` and ClusterIP consumers hit) | Jenkins **build parameter** `EXPOSE_PORT` (default `80`; last build used `9999`) → `k8s/service.yaml` (`port: ${SERVICE_PORT}`) |
| **30080** | `NODE_PORT` | *External* — open on **every** node, the one you type in the browser | Jenkins **build parameter** `NODE_PORT` (default `30080`, fallback `env.deploy`) → `k8s/service.yaml` (`nodePort: ${NODE_PORT_LINE}`) |

Request path: `http://192.168.86.100:30080` → Service `:9999` → pod `:80`.

The Service port (`EXPOSE_PORT`) and the NodePort (`NODE_PORT`) are
independent by design: change either in its file and rebuild — they don't
have to match.

## Repo layout

```
web/                  Static site (nginx-served)
Dockerfile            Multi-stage build, metadata injected via build-args
docker-compose.yml    Orchestration for the *docker* deploy target (all from .env)
.env.example          → copy to .env (gitignored)
env.deploy            Runtime values the pipeline reads (tracked in git)
Jenkinsfile           The pipeline (defaults shown inline)
k8s/deployment.yaml   Template rendered by Jenkins before apply
k8s/service.yaml      Template rendered by Jenkins before apply
kubeconfig            k8s access for the pipeline (gitignored)
```

---

## Step 1 — Local Docker registry + UI + CORS proxy (on `192.168.86.104`)

The registry is **anonymous** (no login) and **plain HTTP** — that's why the
Jenkins agent needs the `insecure-registries` entry in Step 2.

**Files** (on the server at
`/home/pi/HowToGuide/Kubernetes_K8s_PI5_Cluster_v2/registry/`):

### `docker-compose.yml`

```yaml
services:
  registry:
    image: registry:3
    container_name: docker-registry
    restart: always
    ports:
      - "5000:5000"
    environment:
      REGISTRY_STORAGE_FILESYSTEM_ROOTDIRECTORY: /var/lib/registry
      # Needed for the UI's "delete image" button to actually work —
      # registry:3 refuses DELETE requests unless this is set.
      REGISTRY_STORAGE_DELETE_ENABLED: "true"
    volumes:
      - registry-data:/var/lib/registry

  # CORS proxy in front of the registry (see registry-cors-proxy.conf).
  # registry:3 sends no Access-Control-* headers, which breaks the
  # browser-based UI. The UI points at this proxy on :5001; docker
  # push/pull keep using the registry directly on :5000.
  registry-cors-proxy:
    image: nginx:alpine
    container_name: registry-cors-proxy
    restart: always
    ports:
      - "5001:5000"
    volumes:
      - ./registry-cors-proxy.conf:/etc/nginx/conf.d/default.conf:ro
    depends_on:
      - registry

  registry-ui:
    image: joxit/docker-registry-ui:main
    container_name: registry-ui
    restart: always
    ports:
      - "80:80"
    environment:
      - REGISTRY_TITLE= Docker Registry
      - REGISTRY_URL=http://192.168.86.104:5001
      - DELETE_IMAGES=true
      - SHOW_CATALOG_NB_TAGS=true
    depends_on:
      - registry-cors-proxy

volumes:
  registry-data:
```

### `registry-cors-proxy.conf`

```nginx
# CORS proxy for the browser-based Docker Registry UI.
#
# registry:3 does not send Access-Control-* headers, and its OPTIONS
# preflight response only advertises "Allow: GET" — so the UI's fetch()
# calls from the browser are blocked. This little nginx in front of the
# registry:
#   * answers OPTIONS preflights (incl. DELETE, which the UI uses for
#     image deletion)
#   * adds the Access-Control-* headers the browser needs
#
# Docker push/pull keep talking to the registry directly on :5000 —
# only the browser UI goes through this proxy (published on :5001).
server {
    listen 5000;
    server_name _;

    add_header Access-Control-Allow-Origin "*" always;
    add_header Access-Control-Allow-Methods "GET, HEAD, OPTIONS, DELETE" always;
    add_header Access-Control-Allow-Headers "Authorization, Content-Type, If-Match, If-None-Match, Range" always;
    add_header Access-Control-Expose-Headers "Docker-Content-Digest, Docker-Distribution-Api-Version, Link" always;
    add_header Access-Control-Max-Age 86400 always;

    location / {
        if ($request_method = OPTIONS) {
            return 204;
        }
        proxy_pass http://registry:5000;
        proxy_set_header Host $http_host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        # The registry streams large blobs; don't buffer requests.
        proxy_request_buffering off;
        client_max_body_size 0;
    }
}
```

**Why three containers:**

- `:5000` (registry) — what `docker push/pull` talks to. Must stay direct;
  the registry API is not CORS-aware.
- `:5001` (CORS proxy) — what the **browser** talks to. `registry:3` sends no
  CORS headers and its `OPTIONS` response only allows `GET`, so without this
  proxy the UI shows *"0 images in 0 repositories"* plus a red
  `Access-Control-Allow-Origin` error, and the delete button could never
  preflight a `DELETE`. The proxy answers preflights and adds the headers.
- `:80` (UI) — `joxit/docker-registry-ui`. `REGISTRY_URL` must point at the
  **proxy** (`:5001`), not the registry (`:5000`).
- `REGISTRY_STORAGE_DELETE_ENABLED=true` — `registry:3` disables blob deletion
  by default; the UI's `DELETE_IMAGES=true` only shows the button, the
  registry still 405s without this.

**Bring it up / re-apply:**

```bash
cd /home/pi/HowToGuide/Kubernetes_K8s_PI5_Cluster_v2/registry
docker compose up -d          # creates/updates containers, keeps the registry-data volume
```

**Verify:**

```bash
curl -s http://192.168.86.104:5000/v2/                     # → 200 (empty body)
curl -s http://192.168.86.104:5001/v2/_catalog             # → {"repositories":[...]}
curl -si -X OPTIONS -H 'Access-Control-Request-Method: DELETE' \
     http://192.168.86.104:5001/v2/myuser/webapp/tags/latest | head -8   # → 204 + CORS headers
```

Then open `http://192.168.86.104/` — repositories should list (hard-refresh the
tab if it cached the old error).

---

## Step 2 — Jenkins agent (on `192.168.86.104`)

The agent needs: `docker`, `kubectl`, `git`. (No `envsubst`/`gettext-base` —
the `Jenkinsfile` renders the k8s templates itself in Groovy.)

The **one mandatory config** — allow plain-HTTP push to the local registry:

```bash
# /etc/docker/daemon.json
{
  "insecure-registries": ["192.168.86.104:5000"]
}
sudo systemctl restart docker
```

Without this, `docker push` dies in ~0.1 s with
`server gave HTTP response to HTTPS client`.

---

## Step 3 — Jenkins credentials & job configuration

### Credential (one required)

| ID | Type | Content |
|---|---|---|
| `kubeconfig` | Secret file | The kubeconfig for the cluster (this repo's gitignored `kubeconfig` file) |

No registry credential — the registry is anonymous. (The `dockerhub-creds`
ID still referenced in the `Jenkinsfile` is a legacy default and is never
used.)

### Job environment variables (all optional — defaults in parentheses)

| Variable | Default | Purpose |
|---|---|---|
| `GITHUB_REPO` | `myorg/myapp` | `owner/repo` to build |
| `GITHUB_BRANCH` | `main` | Branch to build |
| `GITHUB_USER` | — | Fallback source for `DOCKER_USER` |
| `DOCKER_REGISTRY` | `192.168.86.104:5000` | **Registry API** host:port (never the UI port) |
| `DOCKER_USER` | `myuser` (else `GITHUB_USER`) | Namespace segment in the image name |
| `APP_NAME` | `webapp` | Image name, k8s namespace, labels |
| `NAMESPACE` | `APP_NAME` | k8s namespace (auto-created) |
| `REPLICAS` | `1` | Deployment replicas |
| `BUILD_CONTEXT` | `.` | Docker build context |
| `DEPLOY_TARGET` | `k8s` | `k8s` or `docker` (SSH + compose, legacy) |
| `KUBE_CRED_ID` | `kubeconfig` | Credential ID holding the kubeconfig |
| `CONTAINER_HOST` / `SSH_CRED_ID` | `deploy-server` / `deploy-ssh` | Only for `DEPLOY_TARGET=docker` |

**Build parameters** (on the "Build with Parameters" page):

| Parameter | Default | Meaning |
|---|---|---|
| `EXPOSE_PORT` | `80` | k8s Service port / docker host port (container always serves on 80 internally) |
| `NODE_PORT` | `30080` | *External* port on every cluster node — the one you type in the browser |
| `EXTERNAL_IP` | `192.168.86.100` | node IP printed in the "App URL" line after deploy (any node works) |

`NODE_PORT`/`EXTERNAL_IP` fall back to the `env.deploy` values when empty
(which is always the case on SCM-poll-triggered builds).

**Triggers:** `pollSCM('H/5 * * * *')` — every 5 minutes, plus manual builds.

---

## Step 4 — App configuration

### `web/`
The static site itself. Anything nginx can serve.

### `env.deploy` (tracked — the pipeline reads it)

```env
HOST_PORT=8080        # docker target only (k8s uses EXPOSE_PORT instead)
CONTAINER_PORT=80     # container port (k8s + docker)
CONTAINER_ENV=production
DOMAIN=localhost      # Traefik routing label (docker target)
RESTART_POLICY=unless-stopped
CPU_LIMIT=0.5
MEM_LIMIT=256M

# k8s service exposure (k8s target only)
SERVICE_TYPE=NodePort # NodePort or ClusterIP
NODE_PORT=30080       # fixed NodePort — app at http://<any-node-ip>:30080
EXTERNAL_IP=192.168.86.100  # printed as the app URL in the build log
# (NODE_PORT / EXTERNAL_IP can be overridden per build via Jenkins params)
```

For a **k8s** deploy the values that matter are `CONTAINER_PORT`,
`CPU_LIMIT`, `MEM_LIMIT`, `SERVICE_TYPE`, `NODE_PORT`, `EXTERNAL_IP` (plus
the `EXPOSE_PORT` build parameter). Override locally without committing via
`env.deploy.local` (gitignored).

### `.env` (gitignored — local builds / docker target)
Copy from `.env.example`. Drives `docker-compose.yml` for local or
docker-target deploys (image name, ports, limits, logging).

### `kubeconfig` (gitignored)
Cluster admin access; uploaded to Jenkins as the `kubeconfig` secret-file
credential in Step 3.

---

## Step 5 — Build, deploy, verify

1. Push to the configured GitHub branch (or wait for the 5-min poll).
2. Watch the build at `http://192.168.86.104:8080` — stages:
   **Checkout → Build Docker Image → Run Tests → Push Image → Deploy**.
3. The new image appears in the registry UI:
   `http://192.168.86.104/` → `myuser/webapp` → tag `<build number>` (+ `latest`).
4. On the cluster:

   ```bash
   kubectl -n webapp get deployment,service,pods
   kubectl -n webapp logs deployment/webapp
   ```

5. Reach the app — the Service is a **`NodePort`** (default in
   `env.deploy`), so it is open on **every cluster node** at the fixed
   `NODE_PORT`:

   ```
   http://192.168.86.100:30080     # master
   http://192.168.86.101:30080     # …or any worker node
   ```

   The build log prints the same URL ("App URL: …") after a successful
   deploy. Ad-hoc alternative — `port-forward` from any machine with the
   kubeconfig (uses the service port, not the NodePort):

   ```bash
   kubectl -n webapp port-forward svc/webapp 8080:9999   # <local>:<EXPOSE_PORT>
   ```

   For permanent external routing, add an Ingress in `k8s/` (see the note in
   `k8s/service.yaml`).

### What the pipeline does, stage by stage

- **Build** — multi-stage `Dockerfile`; `build.json` metadata
  (image, build number, timestamp, commit, branch) baked into the image.
- **Run Tests** — container smoke test. The agent runs in a container, so it
  attaches the test container to the agent's docker network and curls its IP
  (published ports aren't reachable from the agent); falls back to a
  published port if the agent has no container network.
- **Push** — first curls `http://<registry>/v2/` and fails fast with a hint if
  you pointed `DOCKER_REGISTRY` at the UI port (`:80`) instead of the API
  (`:5000`). No `docker login` (anonymous registry).
- **Deploy (k8s)** — renders `k8s/*.yaml` templates in Groovy (no external
  tools), `kubectl apply`s deployment + service in `NAMESPACE`, waits
  `rollout status --timeout=180s`; **on any failure it rolls back** to the
  previous good revision (`rollout undo`).

---

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| UI: *"0 images in 0 repositories"* + red `Access-Control-Allow-Origin` error | Registry stack misconfigured: `registry-cors-proxy` not running, or `REGISTRY_URL` still points at `:5000`. `docker ps`, `docker exec registry-ui env \| grep REGISTRY_URL` (must be `:5001`), then `docker compose up -d`. Hard-refresh the browser tab. |
| Push fails in ~0.1 s: `server gave HTTP response to HTTPS client` | Missing `"insecure-registries"` in the agent's `/etc/docker/daemon.json` (Step 2) + `systemctl restart docker`. |
| Push fails: `registry returned HTTP 000/404 at /v2/` | `DOCKER_REGISTRY` is set to the UI port (`:80`) instead of the API port (`:5000`). |
| UI delete button errors (405) | `REGISTRY_STORAGE_DELETE_ENABLED: "true"` missing from the registry service; re-apply the compose. |
| Deploy fails → nothing changed in the cluster | Expected behaviour: the pipeline auto-rolled back. `kubectl -n webapp rollout history deployment/webapp` and check the build log for which stage failed. |
| `EXPOSE_PORT` ignored on poll-triggered builds | Params are empty on SCM-poll builds; the pipeline falls back to `80`. Use "Build with Parameters" to override. |
| Pod `ImagePullBackOff` | Node can't reach `192.168.86.104:5000` — check node→CI-server network, and that the image was actually pushed (`:5001/v2/_catalog`). |
| Registry UI works but shows stale list | Browser cache — hard refresh (the catalog itself is live). |
