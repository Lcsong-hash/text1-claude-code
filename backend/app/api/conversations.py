"""会话接口：本任务只提供新建会话与读取消息历史，完整 CRUD 留给后续任务。"""

from typing import Annotated

from fastapi import APIRouter, Depends, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_owned_conversation
from app.db import get_db
from app.models import Conversation, Message, User
from app.schemas import ConversationOut, MessageOut
from app.security import get_current_user

router = APIRouter(prefix="/api/conversations", tags=["会话"])

DEFAULT_TITLE = "新对话"


@router.post("", response_model=ConversationOut, status_code=status.HTTP_201_CREATED)
async def create_conversation(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Conversation:
    """为当前用户新建会话，标题取默认值“新对话”。"""
    conversation = Conversation(user_id=user.id, title=DEFAULT_TITLE)
    db.add(conversation)
    await db.commit()
    await db.refresh(conversation)
    return conversation


@router.get("/{conversation_id}/messages", response_model=list[MessageOut])
async def list_messages(
    conversation: Annotated[Conversation, Depends(get_owned_conversation)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[Message]:
    """按时间升序返回会话内的全部消息，assistant 行含思考内容、来源与用量。"""
    result = await db.scalars(
        select(Message)
        .where(Message.conversation_id == conversation.id)
        .order_by(Message.id)
    )
    return list(result)
