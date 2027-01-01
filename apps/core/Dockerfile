# One image for every process of the core application. The command chooses which: dist/main-api.js (default),
# dist/main-worker.js or dist/main-realtime.js. Build from the repository root: docker build -f apps/core/Dockerfile .
FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS build
WORKDIR /repo
RUN npm install --global --ignore-scripts pnpm@11.29.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/contracts/package.json packages/contracts/
COPY apps/core/package.json apps/core/
# Packages are kept between builds. Without this each change to the code downloads all of them again.
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile
COPY . .
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store pnpm exec tsc -b apps/core \
  && pnpm --filter @saas/core deploy --prod --legacy /app

# No shell or package manager: less to patch, and less for an attacker to use.
FROM gcr.io/distroless/nodejs26-debian13@sha256:351a33934f885827006929ac6195ad0b6dacd860f039285affa9ff7f23daa578
WORKDIR /app
ENV NODE_ENV=production NODE_OPTIONS="--enable-source-maps --import /app/dist/instrumentation.js"
COPY --from=build /app .
USER nonroot
EXPOSE 3000
CMD ["dist/main-api.js"]
