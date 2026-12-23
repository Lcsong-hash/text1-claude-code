"""注册、登录、登出与当前用户接口。"""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.models import User
from app.schemas import LoginIn, RegisterIn, UserOut
from app.security import (
    clear_session_cookie,
    create_token,
    get_current_user,
    hash_password,
    set_session_cookie,
    verify_password,
)

router = APIRouter(prefix="/api/auth", tags=["鉴权"])

# bcrypt 只处理前 72 字节，超长密码会静默截断，必须在入口拒绝
MAX_PASSWORD_BYTES = 72

# 用户名不存在与密码错误共用同一句提示，避免被用来枚举用户名
LOGIN_FAILED_MESSAGE = "用户名或密码错误"

# 用户不存在时也做一次哈希比对，让两种失败的耗时接近，避免通过响应时间枚举用户名
DUMMY_PASSWORD_HASH = "$2b$12$BQ1fBCqWk4kY0OO21phXQu2byUgUfmaDgHZIcbdKtvLsWsAopuAW."


def _check_password_bytes(password: str) -> None:
    """拒绝超过 bcrypt 上限的密码，避免出现相同前缀即可登录的漏洞。"""
    if len(password.encode("utf-8")) > MAX_PASSWORD_BYTES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"密码长度不能超过 {MAX_PASSWORD_BYTES} 字节",
        )


@router.post("/register", response_model=UserOut, status_code=status.HTTP_201_CREATED)
async def register(
    payload: RegisterIn,
    response: Response,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> User:
    """注册新用户，成功后直接下发会话 Cookie。"""
    _check_password_bytes(payload.password)

    existing = await db.scalar(select(User.id).where(User.username == payload.username))
    if existing is not None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="用户名已存在")

    user = User(username=payload.username, password_hash=hash_password(payload.password))
    db.add(user)
    try:
        await db.commit()
    except IntegrityError:
        # 并发注册同名用户时由唯一约束兜底，同样返回 400
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="用户名已存在"
        ) from None

    await db.refresh(user)
    set_session_cookie(response, create_token(user.id))
    return user


@router.post("/login", response_model=UserOut)
async def login(
    payload: LoginIn,
    response: Response,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> User:
    """校验用户名与密码，成功后重新签发会话 Cookie。"""
    user = await db.scalar(select(User).where(User.username == payload.username))
    if user is None:
        # 对固定哈希做一次无效比对，使“用户不存在”与“密码错误”的耗时一致
        verify_password(payload.password, DUMMY_PASSWORD_HASH)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=LOGIN_FAILED_MESSAGE)
    if not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=LOGIN_FAILED_MESSAGE)

    set_session_cookie(response, create_token(user.id))
    return user


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(response: Response) -> None:
    """清除会话 Cookie，客户端侧立即视为登出。"""
    clear_session_cookie(response)


@router.get("/me", response_model=UserOut)
async def me(current_user: Annotated[User, Depends(get_current_user)]) -> User:
    """返回当前登录用户。"""
    return current_user
