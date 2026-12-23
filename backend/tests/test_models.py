"""数据模型单元测试。"""

from datetime import UTC, datetime, timedelta

from sqlalchemy import Text, delete, func, select
from sqlalchemy.dialects import mysql
from sqlalchemy.dialects.mysql import LONGTEXT

from app.models import Conversation, Message, User


async def test_create_user_and_conversation_cascade(session):
    """通过 SQL DELETE 直接删除会话时，数据库外键 ondelete=CASCADE 一并删除消息。"""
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

    # 绕过 ORM cascade，直接执行 SQL DELETE 以检验数据库层 ondelete="CASCADE"
    await session.execute(delete(Conversation).where(Conversation.id == conv.id))
    await session.commit()

    count = await session.scalar(select(func.count()).select_from(Message))
    assert count == 0


def test_message_columns_use_mysql_longtext_variant():
    """content 与 reasoning_content 在 MySQL 方言下解析为 LONGTEXT，而非普通 Text。"""
    mysql_dialect = mysql.dialect()
    for col_name in ("content", "reasoning_content"):
        col_type = Message.__table__.c[col_name].type
        mysql_impl = col_type.dialect_impl(mysql_dialect)
        assert isinstance(mysql_impl, LONGTEXT), f"{col_name} 未在 MySQL 下使用 LONGTEXT"
        # 普通 Text 在 MySQL 下解析为 TEXT（非 LONGTEXT），证明上述断言有能力失败
        plain_impl = Text().dialect_impl(mysql_dialect)
        assert type(mysql_impl) is not type(plain_impl)
        assert isinstance(plain_impl, Text) and not isinstance(plain_impl, LONGTEXT)


async def test_message_accepts_long_text(session):
    """200KB 长文本与思考内容写入后可原样读回。"""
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
    assert len(msg.content) == len(long_content)
    assert msg.content == long_content
    assert msg.reasoning_content == "思考过程"


async def test_conversation_ordered_by_updated_at(session):
    """修改会话标题触发 onupdate 自动刷新 updated_at，使该会话排到最前。"""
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

    older_id = older.id
    old_updated_at = await session.scalar(
        select(Conversation.updated_at).where(Conversation.id == older_id)
    )
    # 只通过 ORM 修改 title，不手工指定 updated_at，依赖 onupdate 触发刷新
    session.expire_all()
    older_obj = await session.get(Conversation, older_id)
    older_obj.title = "较早会话（已重命名）"
    await session.commit()

    session.expire_all()
    new_updated_at = await session.scalar(
        select(Conversation.updated_at).where(Conversation.id == older_id)
    )
    assert new_updated_at > old_updated_at
    assert (await session.scalars(stmt)).all() == ["较早会话（已重命名）", "较新会话"]
