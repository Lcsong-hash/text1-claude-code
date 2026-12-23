"""密码哈希、JWT 会话令牌与当前用户依赖。"""

from datetime import UTC, datetime, timedelta
from typing import Annotated

import bcrypt
import jwt
from fastapi import Cookie, Depends, HTTPException, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.db import get_db
from app.models import User

COOKIE_NAME = "session"


class AuthError(Exception):
    """令牌无效、过期或用户不存在时抛出的鉴权异常。"""


def hash_password(plain: str) -> str:
    """使用 bcrypt 生成密码哈希。"""
    return bcrypt.hashpw(plain.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def verify_password(plain: str, hashed: str | None) -> bool:
    """校验密码；哈希为空、格式非法或密码超长时返回 False 而不抛异常。"""
    try:
        return bcrypt.checkpw(plain.encode("utf-8"), hashed.encode("utf-8"))  # type: ignore[union-attr]
    except (AttributeError, TypeError, ValueError):
        # hashed 为 None（库里脏数据）时 .encode 抛 AttributeError，同样按校验失败处理
        return False


def create_token(user_id: int) -> str:
    """签发携带用户 ID 的 JWT，有效期取配置中的分钟数。"""
    expire = datetime.now(UTC) + timedelta(minutes=settings.jwt_expire_minutes)
    payload = {"sub": str(user_id), "exp": expire}
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")


def decode_token(token: str) -> int:
    """解析 JWT 并返回用户 ID，任何解析失败统一抛 AuthError。"""
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=["HS256"])
        return int(payload["sub"])
    except (jwt.PyJWTError, KeyError, TypeError, ValueError) as exc:
        raise AuthError("令牌无效") from exc


def set_session_cookie(response: Response, token: str) -> None:
    """在响应中写入 httpOnly 会话 Cookie。"""
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=settings.jwt_expire_minutes * 60,
        httponly=True,
        samesite="lax",
        secure=False,
        path="/",
    )


def clear_session_cookie(response: Response) -> None:
    """写入 Max-Age=0 的同名 Cookie，令浏览器立即失效会话。"""
    response.delete_cookie(
        key=COOKIE_NAME,
        path="/",
        httponly=True,
        samesite="lax",
        secure=False,
    )


async def get_current_user(
    db: Annotated[AsyncSession, Depends(get_db)],
    token: Annotated[str | None, Cookie(alias=COOKIE_NAME)] = None,
) -> User:
    """从会话 Cookie 解析当前用户；未登录或令牌失效统一返回 401“未登录”。"""
    if not token:
        raise HTTPException(status_code=401, detail="未登录")
    try:
        user_id = decode_token(token)
    except AuthError:
        raise HTTPException(status_code=401, detail="未登录") from None
    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=401, detail="未登录")
    return user
