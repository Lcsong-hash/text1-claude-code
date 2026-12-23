"""FastAPI 应用入口（最小骨架，后续任务挂载业务路由）。"""

from typing import Annotated

from fastapi import Depends, FastAPI
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db

app = FastAPI(title="DeepSeek 聊天后端")


@app.get("/api/health")
async def health(db: Annotated[AsyncSession, Depends(get_db)]):
    """健康检查：数据库可执行 SELECT 1 时返回 200，否则返回 503。"""
    try:
        await db.execute(text("SELECT 1"))
    except SQLAlchemyError:
        return JSONResponse(status_code=503, content={"status": "error"})
    return {"status": "ok"}
