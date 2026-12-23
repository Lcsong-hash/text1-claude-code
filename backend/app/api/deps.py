"""会话访问依赖：所有会话读取都必须经过这里，保证按 user_id 隔离。"""

from typing import Annotated

from fastapi import Depends, HTTPException, Path, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.models import Conversation, User
from app.security import get_current_user


async def get_owned_conversation(
    conversation_id: Annotated[int, Path()],
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Conversation:
    """按 id + user_id 查询会话。

    查询条件里始终带上 `user_id`，这是数据隔离的唯一手段；
    不存在与不属于当前用户统一返回 404“会话不存在”，不泄露会话是否存在。
    """
    conversation = await db.scalar(
        select(Conversation).where(
            Conversation.id == conversation_id,
            Conversation.user_id == user.id,
        )
    )
    if conversation is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="会话不存在")
    return conversation
