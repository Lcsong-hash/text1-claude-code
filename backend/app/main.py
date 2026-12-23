"""FastAPI 应用入口：装配业务路由与健康检查。"""

from typing import Annotated

from fastapi import Depends, FastAPI
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import router as auth_router
from app.db import get_db

app = FastAPI(title="DeepSeek 聊天后端")

app.include_router(auth_router)


@app.get("/api/health")
async def health(db: Annotated[AsyncSession, Depends(get_db)]):
    """健康检查：数据库可执行 SELECT 1 时返回 200，否则返回 503。"""
    try:
        await db.execute(text("SELECT 1"))
    except SQLAlchemyError:
        return JSONResponse(status_code=503, content={"status": "error"})
    return {"status": "ok"}
