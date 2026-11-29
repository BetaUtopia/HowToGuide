# ---------------------------------------------------------------------------
# Dockerfile — multi-stage build for a static HTML/CSS/JS website
#
# Dynamic by design:
#   • Build metadata is injected via --build-args at build time
#   • Nginx listens on 80 (see nginx.conf); NGINX_PORT only drives EXPOSE and
#     the healthcheck — it does NOT change the actual listener port
#   • No hardcoded registry, image name, or tag — all come from env/args
# ---------------------------------------------------------------------------

# ===== Stage 1: metadata =====
ARG SERVE_BASE=nginx:1.27-alpine
ARG BUILD_BASE=alpine:3.21

FROM ${BUILD_BASE} AS meta

ARG IMAGE_NAME=webapp
ARG BUILD_NUMBER=unknown
ARG BUILD_TIMESTAMP=unknown
ARG GIT_COMMIT=none
ARG GIT_BRANCH=unknown

RUN mkdir -p /buildinfo \
    && printf '{"image":"%s","build":"%s","builtAt":"%s","commit":"%s","branch":"%s"}\n' \
           "${IMAGE_NAME}" "${BUILD_NUMBER}" "${BUILD_TIMESTAMP}" "${GIT_COMMIT}" "${GIT_BRANCH}" \
         > /buildinfo/build.json

# ===== Stage 2: serve =====
FROM ${SERVE_BASE}

# Runtime env vars (override via docker-compose or `docker run --env`)
ENV NGINX_PORT=80
ENV CONTAINER_ENV=production

# Static assets
COPY --from=meta /buildinfo/build.json /usr/share/nginx/html/build.json
COPY web/ /usr/share/nginx/html/

# Explicit server config (no-store cache headers — see nginx.conf)
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE ${NGINX_PORT}

HEALTHCHECK --interval=30s --timeout=3s --retries=3 \
  CMD wget -qO- http://localhost:${NGINX_PORT}/ || exit 1

CMD ["nginx", "-g", "daemon off;"]
