"""请求与响应数据模型。"""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

# 模型白名单：非法值由 pydantic 拦截，返回 422
ChatModel = Literal["deepseek-flash", "deepseek-v4-pro"]


class RegisterIn(BaseModel):
    """注册请求体：用户名限定字符集，密码最少 6 个字符。"""

    username: str = Field(min_length=3, max_length=32, pattern=r"^[A-Za-z0-9_]+$")
    password: str = Field(min_length=6)


class LoginIn(BaseModel):
    """登录请求体。"""

    username: str = Field(min_length=1, max_length=32)
    password: str = Field(min_length=1)


class UserOut(BaseModel):
    """对外暴露的用户信息，不含密码哈希。"""

    model_config = ConfigDict(from_attributes=True)

    id: int
    username: str


class ChatIn(BaseModel):
    """对话请求体。

    内容长度（strip 后 1–8000）与空白校验放在接口内做，以便统一返回 400；
    `model` 用 Literal 白名单，非法模型由 pydantic 返回 422。
    """

    content: str
    model: ChatModel = "deepseek-flash"
    thinking: bool = False
    web_search: bool = False


class ConversationOut(BaseModel):
    """会话对外的精简表示。"""

    model_config = ConfigDict(from_attributes=True)

    id: int
    title: str
    updated_at: datetime


class SourceOut(BaseModel):
    """来源卡片：只暴露 spec §6 约定的五个字段，不透传上游原始结构。

    字段全部可选并做宽松转换：上游来源行可能缺 `url`、`published_at` 也可能是
    整数时间戳。历史接口是演示关键路径，一行脏来源不能让整个会话 500，
    因此这里只做裁剪与兜底，不拒绝数据。
    """

    url: str | None = None
    title: str | None = None
    snippet: str | None = None
    site_name: str | None = None
    published_at: str | None = None

    @field_validator("published_at", mode="before")
    @classmethod
    def coerce_published_at(cls, value: object) -> str | None:
        """把整数/其它标量时间统一转成字符串；None 与非标量按缺失处理。"""
        if value is None:
            return None
        if isinstance(value, str):
            return value
        if isinstance(value, int | float):
            return str(value)
        return None


class MessageOut(BaseModel):
    """消息对外表示：assistant 行带上思考、来源与用量，供历史回看渲染。"""

    model_config = ConfigDict(from_attributes=True)

    id: int
    role: str
    content: str
    reasoning_content: str | None = None
    sources: list[SourceOut] | None = None
    usage: dict | None = None
    finish_reason: str | None = None
    model: str
    thinking: bool
    web_search: bool
    created_at: datetime
