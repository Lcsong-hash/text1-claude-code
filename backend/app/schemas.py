"""请求与响应数据模型。"""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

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
    """来源卡片：只暴露 spec §6 约定的字段，不透传上游原始结构。"""

    url: str
    title: str | None = None
    snippet: str | None = None
    site_name: str | None = None
    published_at: str | None = None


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
