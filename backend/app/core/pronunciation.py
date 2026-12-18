"""Configuration for the unverified Blaze pronunciation contract."""

from typing import Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, Field, SecretStr


class PronunciationSettings(BaseModel):
    """Opt-in transport and per-process practice limits."""

    enabled: bool = False
    contract_confirmed: bool = False
    url: str = ""
    path: str = ""
    method: Literal["", "POST", "PUT", "PATCH"] = ""
    encoding: Literal["", "multipart"] = ""
    model: Literal["blaze-pronunciation-1"] = "blaze-pronunciation-1"
    language: Literal["en-GB", "en-US"] = "en-GB"
    strictness: float = Field(default=0.3, ge=0, le=1)
    denoise: bool = False
    record_seconds: int = Field(default=6, ge=1, le=15)
    max_bytes: int = Field(default=192044, gt=44, le=480044)
    timeout: float = Field(default=15, gt=0, le=120)
    daily_attempts: int = Field(default=30, ge=1)
    daily_seconds: int = Field(default=90, ge=1)
    minute_limit: int = Field(default=8, ge=1)
    concurrency: int = Field(default=1, ge=1)
    process_seconds: int = Field(default=300, ge=1)
    credit_limit: int = Field(default=1000, ge=1)
    credits_per_second: int = Field(default=1, ge=1)
    usage_db_path: str = ""

    def ready(self, key: SecretStr | None) -> bool:
        """Require confirmation, durable usage DB and a scoped HTTPS origin."""
        try:
            origin = urlsplit(self.url)
            host = origin.hostname
            _ = origin.port
        except ValueError:
            return False
        usage_path = self.usage_db_path.strip()
        return bool(
            self.enabled
            and self.contract_confirmed
            and usage_path
            and usage_path != ":memory:"
            and "\x00" not in usage_path
            and key
            and key.get_secret_value()
            and origin.scheme == "https"
            and host
            and origin.username is None
            and not origin.password
            and not origin.query
            and not origin.fragment
            and origin.path in ("", "/")
            and self.path.startswith("/")
            and not self.path.startswith("//")
            and not any(char in self.path for char in ("?", "#", chr(92)))
            and self.method
            and self.encoding
        )
