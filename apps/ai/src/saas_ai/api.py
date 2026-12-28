"""Starts the API: python -m saas_ai.api"""

import uvicorn
from fastapi import FastAPI
from openai import AsyncOpenAI

from .config import load_settings
from .conversations import Conversations, Preferences
from .http.app import create_app
from .knowledge.embeddings import Embeddings
from .knowledge.index import Index
from .platform.database import Database
from .platform.logs import set_up_logs
from .platform.telemetry import set_up_telemetry
from .runs import Runs


def build() -> FastAPI:
    settings = load_settings()
    set_up_logs("ai", settings.log_level)
    set_up_telemetry("ai", settings.otel_exporter_otlp_endpoint)
    database = Database(settings.database_url_ai.get_secret_value(), settings.database_pool_size)
    openai = AsyncOpenAI(
        api_key=settings.openai_api_key.get_secret_value(), base_url=settings.openai_base_url
    )
    return create_app(
        database=database,
        runs=Runs(database, settings.ai_model),
        conversations=Conversations(database),
        preferences=Preferences(database),
        index=Index(database, Embeddings(openai, settings.embedding_model)),
        secrets=settings.ai_service_secrets,
    )


def main() -> None:
    uvicorn.run(
        build(),
        host="0.0.0.0",  # noqa: S104 - in a container, reachable only from the network of the services
        port=8000,
        log_config=None,
        access_log=False,
        server_header=False,
        # Less than the time that the platform waits before it kills the process.
        timeout_graceful_shutdown=20,
    )


if __name__ == "__main__":
    main()
