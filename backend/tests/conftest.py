"""pytest 公共夹具：在导入应用前注入测试环境变量。"""

import os

import pytest_asyncio
from sqlalchemy import event
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

# 必须在导入 app.config 之前设置，避免单测依赖真实 .env
os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("JWT_SECRET", "test-jwt-secret-key-for-pytest")
os.environ.setdefault("DEEPSEEK_API_KEY", "sk-test-dummy-key")

import httpx
from httpx import ASGITransport

from app.db import get_db
from app.main import app
from app.models import Base


@pytest_asyncio.fixture
async def async_engine():
    """提供基于内存 SQLite 的异步引擎，开启外键约束并共享同一连接。"""
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        poolclass=StaticPool,
    )

    @event.listens_for(engine.sync_engine, "connect")
    def _enable_foreign_keys(dbapi_conn, _connection_record):
        cursor = dbapi_conn.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield engine
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    await engine.dispose()


@pytest_asyncio.fixture
async def session(async_engine):
    """提供绑定到测试引擎的数据库会话。"""
    maker = async_sessionmaker(async_engine, expire_on_commit=False)
    async with maker() as db_session:
        yield db_session


@pytest_asyncio.fixture
async def client(session):
    """提供绑定测试数据库会话的 ASGI HTTP 客户端。"""
    async def _override_get_db():
        yield session

    app.dependency_overrides[get_db] = _override_get_db
    async with httpx.AsyncClient(
        transport=ASGITransport(app=app), base_url="http://testserver"
    ) as http_client:
        yield http_client
    app.dependency_overrides.clear()
