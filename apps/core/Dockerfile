# One image for every process of the core application. The command chooses which: dist/main-api.js (default),
# dist/main-worker.js or dist/main-realtime.js. Build from the repository root: docker build -f apps/core/Dockerfile .
FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS base
WORKDIR /repo
RUN npm install --global --ignore-scripts pnpm@11.29.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/contracts/package.json packages/contracts/
COPY apps/core/package.json apps/core/

FROM base AS build
# Packages are kept between builds. Without this each change to the code downloads all of them again.
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile
COPY . .
RUN pnpm exec tsc -b apps/core

# What runs in production, in exactly the versions that the tests used.
FROM base AS packages
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
  pnpm install --frozen-lockfile --prod --filter '@saas/core...'

# No shell or package manager: less to patch, and less for an attacker to use.
FROM gcr.io/distroless/nodejs26-debian13@sha256:351a33934f885827006929ac6195ad0b6dacd860f039285affa9ff7f23daa578
WORKDIR /app/apps/core
ENV NODE_ENV=production
# The packages seldom change, so they are a layer of their own. A release then sends only the few MB of our code.
COPY --from=packages /repo /app
COPY --from=build /repo/packages/contracts/dist /app/packages/contracts/dist
COPY --from=build /repo/apps/core/dist dist
USER nonroot
EXPOSE 3000
# Here and not in NODE_OPTIONS, which the small program of a health check would read too.
ENTRYPOINT ["/nodejs/bin/node", "--enable-source-maps", "--import", "/app/apps/core/dist/instrumentation.js"]
CMD ["dist/main-api.js"]
# Shown by /health/live, in the logs and in every trace. Last, because it is different in each release.
ARG VERSION=dev
ENV APP_VERSION=$VERSION OTEL_RESOURCE_ATTRIBUTES=service.version=$VERSION
