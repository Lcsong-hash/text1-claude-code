"""应用配置：读取环境变量并在启动时校验必要项。"""

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """全局配置项，未提供必要环境变量时启动即报错。"""

    database_url: str
    jwt_secret: str
    deepseek_api_key: str
    deepseek_base_url: str = "https://api.deepseek.com"
    jwt_expire_minutes: int = 7 * 24 * 60

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    @field_validator("deepseek_api_key")
    @classmethod
    def not_empty(cls, v: str) -> str:
        """拒绝空白的 DeepSeek API Key。"""
        if not v or not v.strip():
            raise ValueError("缺少 DEEPSEEK_API_KEY")
        return v


settings = Settings()
