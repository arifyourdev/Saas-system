# The web app. Its settings are read when it starts, so one image serves every environment. Build from the
# repository root: docker build -f apps/web/Dockerfile .
FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS build
WORKDIR /repo
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm install --global --ignore-scripts pnpm@11.29.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/contracts/package.json packages/contracts/
COPY apps/web/package.json apps/web/
# Packages are kept between builds. Without this each change to the code downloads all of them again.
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile
COPY . .
RUN pnpm exec tsc -b packages/contracts \
  && pnpm --filter @saas/web build \
  && mv apps/web/.next/static apps/web/.next/standalone/apps/web/.next/static

# No shell or package manager: less to patch, and less for an attacker to use.
FROM gcr.io/distroless/nodejs26-debian13@sha256:351a33934f885827006929ac6195ad0b6dacd860f039285affa9ff7f23daa578
WORKDIR /app
# Keeps connections longer than Nginx does (60 s), which could otherwise use one just as it is closed here.
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3100 KEEP_ALIVE_TIMEOUT=65000
COPY --from=build /repo/apps/web/.next/standalone .
USER nonroot
EXPOSE 3100
CMD ["apps/web/server.js"]
# Shown by /health. Last, because it is different in each release.
ARG VERSION=dev
ENV APP_VERSION=$VERSION
