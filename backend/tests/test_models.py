"""数据模型单元测试。"""

from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select

from app.models import Conversation, Message, User


async def test_create_user_and_conversation_cascade(session):
    """删除会话后，其下消息通过级联一并删除。"""
    user = User(username="alice", password_hash="hashed-password")
    session.add(user)
    await session.flush()

    conv = Conversation(user_id=user.id, title="测试会话")
    session.add(conv)
    await session.flush()

    msg = Message(
        conversation_id=conv.id,
        role="user",
        content="你好",
        model="deepseek-flash",
        thinking=False,
        web_search=False,
    )
    session.add(msg)
    await session.commit()

    await session.delete(conv)
    await session.commit()

    count = await session.scalar(select(func.count()).select_from(Message))
    assert count == 0


async def test_message_accepts_long_text(session):
    """200KB 长文本写入后可原样读回。"""
    user = User(username="bob", password_hash="hashed-password")
    session.add(user)
    await session.flush()

    conv = Conversation(user_id=user.id, title="长文本会话")
    session.add(conv)
    await session.flush()

    long_content = "深" * (200 * 1024)
    msg = Message(
        conversation_id=conv.id,
        role="assistant",
        content=long_content,
        reasoning_content="思考过程",
        model="deepseek-flash",
        thinking=True,
        web_search=False,
    )
    session.add(msg)
    await session.commit()

    await session.refresh(msg)
    loaded = msg
    assert len(loaded.content) == len(long_content)
    assert loaded.content == long_content


async def test_conversation_ordered_by_updated_at(session):
    """会话按 updated_at 倒序排列，更新的会话排在最前。"""
    user = User(username="carol", password_hash="hashed-password")
    session.add(user)
    await session.flush()

    now = datetime.now(UTC)
    older = Conversation(
        user_id=user.id,
        title="较早会话",
        created_at=now - timedelta(hours=2),
        updated_at=now - timedelta(hours=2),
    )
    newer = Conversation(
        user_id=user.id,
        title="较新会话",
        created_at=now - timedelta(hours=1),
        updated_at=now - timedelta(hours=1),
    )
    session.add_all([older, newer])
    await session.commit()

    stmt = select(Conversation.title).order_by(Conversation.updated_at.desc())
    assert (await session.scalars(stmt)).all() == ["较新会话", "较早会话"]

    older.updated_at = datetime.now(UTC) + timedelta(hours=1)
    await session.commit()

    assert (await session.scalars(stmt)).all() == ["较早会话", "较新会话"]
