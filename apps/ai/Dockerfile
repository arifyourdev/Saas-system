# One image for the API and the worker of the AI service. The command chooses which: saas_ai.api (default) or
# saas_ai.worker. Build it with: docker build apps/ai
FROM python:3.15-slim-trixie@sha256:0f67aa500f18586fe4e9bb124c4431661e28e5254fddab76027fc8b8fc751b8a AS base

FROM base AS build
COPY --from=ghcr.io/astral-sh/uv:0.14.0@sha256:63f073253f2826c7776cfd6072c08003422c4ada0ed87c7edc734ad2358f2c7f /uv /bin/uv
WORKDIR /build
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PROJECT_ENVIRONMENT=/app UV_PYTHON_DOWNLOADS=never
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY src src
RUN uv sync --frozen --no-dev --no-editable

# Style, types and tests. Started by apps/ai/test.sh, next to a database. It may be root, because it never serves anybody.
FROM build AS test
RUN uv sync --frozen --no-editable
COPY tests tests
ENV PATH=/app/bin:$PATH
# nosemgrep: dockerfile.security.missing-user.missing-user
CMD ["sh", "-ec", "ruff check . && ruff format --check . && mypy && pytest"]

FROM base AS service
RUN useradd --system --uid 10001 --no-create-home app
COPY --from=build /app /app
ENV PATH=/app/bin:$PATH PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
USER app
EXPOSE 8000
CMD ["python", "-m", "saas_ai.api"]
# Shown by /health/live, in the logs and in every trace. Last, because it is different in each release.
ARG VERSION=dev
ENV APP_VERSION=$VERSION OTEL_RESOURCE_ATTRIBUTES=service.version=$VERSION

# Answers by fixed rules in place of the model and the embeddings. For tests and demonstrations only.
FROM service AS demo
WORKDIR /demo
COPY tests tests
EXPOSE 9000
CMD ["python", "-m", "tests.demo"]

# The image without a target is the service.
FROM service
