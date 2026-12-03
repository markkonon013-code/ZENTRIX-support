from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    app_name: str = "ZENTRIX SUPPORT"
    environment: str = "development"
    secret_key: str = "development-only-change-this-secret"
    access_token_expire_minutes: int = 60
    database_url: str = "sqlite:///./zentrix_support.db"
    cors_origins: str = "http://localhost:8000,http://127.0.0.1:8000"
    bootstrap_admin_email: str = ""
    bootstrap_admin_password: str = ""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    @property
    def allowed_origins(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
