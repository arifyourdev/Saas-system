# One release: which three images belong together, the migrations for them, and the files that a server needs to start them.
# A server takes what this image says, so its signature covers all of it. Built by publish.ts.
FROM ghcr.io/amacneil/dbmate:2@sha256:cf738768465232029c7f74bf0512f8e7d3a50e074ee59dcdc36843b5916b46a4
ENV DBMATE_MIGRATIONS_DIR=/release/migrations DBMATE_MIGRATIONS_TABLE=app.schema_migrations DBMATE_NO_DUMP_SCHEMA=true
COPY infra/server/compose.yaml infra/server/compose.app.yaml infra/server/nginx.conf infra/server/unavailable.html /release/
COPY --chmod=755 infra/server/deploy.sh infra/server/saas /release/
COPY db/migrations /release/migrations
COPY db/bootstrap /release/files/bootstrap
COPY infra/compose/pgbouncer /release/files/pgbouncer
ARG VERSION CORE_IMAGE WEB_IMAGE AI_IMAGE
RUN echo "$VERSION" >/release/version \
  && printf 'CORE_IMAGE=%s\nWEB_IMAGE=%s\nAI_IMAGE=%s\n' "$CORE_IMAGE" "$WEB_IMAGE" "$AI_IMAGE" >/release/images.env
# Applies the migrations. deploy.sh says to which database.
CMD ["migrate", "--strict"]
