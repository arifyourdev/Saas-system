"""Settings, read once at the start. A wrong one stops the process with its name, never its value."""

from typing import Annotated, Self

from pydantic import Field, SecretStr, ValidationError, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

MIN_SECRET = 32


class Settings(BaseSettings):
    model_config = SettingsConfigDict(hide_input_in_errors=True, extra="ignore", env_ignore_empty=True)

    database_url_ai: SecretStr
    database_pool_size: int = Field(default=10, ge=1, le=100)

    core_url: str
    # One, or two separated by a comma while one replaces the other. The first is used for calls to the core.
    ai_service_secrets: Annotated[tuple[SecretStr, ...], NoDecode]

    openai_api_key: SecretStr
    # Only for tests and demonstrations, which run an imitation of it.
    openai_base_url: str | None = None
    ai_model: str = "gpt-6-luna"
    embedding_model: str = "text-embedding-3-large"

    # Runs at the same time in one worker, and of one organization in all workers together.
    ai_worker_concurrency: int = Field(default=8, ge=1, le=64)
    ai_runs_per_organization: int = Field(default=3, ge=1, le=50)

    log_level: str = "info"
    otel_exporter_otlp_endpoint: str | None = None

    @field_validator("ai_service_secrets", mode="before")
    @classmethod
    def _split(cls, value: object) -> object:
        return tuple(value.split(",")) if isinstance(value, str) else value

    @model_validator(mode="after")
    def _check_secrets(self) -> Self:
        lengths = [len(secret.get_secret_value()) for secret in self.ai_service_secrets]
        if len(lengths) not in {1, 2} or min(lengths) < MIN_SECRET:
            raise ValueError("ai_service_secrets: one or two, each with at least 32 characters")
        return self


def load_settings() -> Settings:
    try:
        return Settings()
    except ValidationError as error:
        problems = "\n".join(
            f"  {'.'.join(str(part) for part in one['loc']).upper() or 'settings'}: {one['msg']}"
            for one in error.errors(include_input=False, include_url=False)
        )
        raise SystemExit(f"Invalid settings:\n{problems}") from None
