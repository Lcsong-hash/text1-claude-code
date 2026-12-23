"""请求与响应数据模型。"""

from pydantic import BaseModel, ConfigDict, Field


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
