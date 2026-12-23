"""对话 SSE 端点：历史拼装、会话级并发锁、事件流与消息落库。"""

import asyncio
import contextlib
import json
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from datetime import UTC, datetime
from typing import Annotated

import anyio
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import StreamingResponse
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_owned_conversation
from app.db import get_db
from app.deepseek.client import UpstreamError, stream_chat
from app.deepseek.normalize import StreamState, normalize_chunk
from app.models import Conversation, Message
from app.schemas import ChatIn

router = APIRouter(prefix="/api/conversations", tags=["对话"])

# 会话默认标题；仍为此值时说明还没起过标题
DEFAULT_TITLE = "新对话"
# 消息正文（strip 后）上限
MAX_CONTENT_CHARS = 8000
# 首轮自动标题的截断长度
TITLE_MAX_CHARS = 20
# 心跳间隔（秒）：防止中间层因长时间无字节而断开
PING_INTERVAL_SECONDS = 15.0

# 进程内会话锁：同一会话同一时刻只允许一条生成中的流
_conversation_locks: dict[int, asyncio.Lock] = {}

# 上游迭代正常结束的哨兵值（与 chunk dict 区分）
_STREAM_FINISHED = object()


def frame(event: str, data: dict) -> str:
    """按 SSE 帧格式序列化一条事件。"""
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


class FinalizingStreamingResponse(StreamingResponse):
    """流式响应：无论流怎样结束，都会执行一次收尾回调。

    生成器自身的 `finally` 只在它真正开始迭代后才生效；客户端在第一个字节
    之前断开时，Starlette 会在开始迭代前就中止，会话锁将永远锁住。把收尾
    放在响应对象的 `__call__` 里可以覆盖这种情况。
    """

    def __init__(
        self,
        content: AsyncIterator[str],
        *,
        finalize: Callable[[], Awaitable[None]],
        **kwargs,
    ) -> None:
        super().__init__(content, **kwargs)
        self._finalize = finalize

    async def __call__(self, scope, receive, send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            await self._finalize()


def build_history(messages: list[Message], *, include_reasoning: bool) -> list[dict]:
    """把库里的消息重建成上游 `messages` 数组。

    `include_reasoning` 必须传本轮的 `web_search`（spec §3.8）：带 tools 时，
    历史里每条 assistant 消息都必须原样回传 `reasoning_content`（没有则回传空串），
    否则上游直接返回 400；不带 tools 时不得出现该键。
    这里与每条消息自己的 `thinking` 开关无关——thinking 只影响本轮生成。
    """
    history: list[dict] = []
    for message in messages:
        if message.role == "assistant":
            # 只有「正文、思考、工具调用」全空的占位行才可以丢弃：那是上一轮
            # 一开始就失败的回合，没有任何可回放的内容。带 server_tool_calls
            # 的空正文行是真实上下文（例如只做了搜索），必须保留。
            if not message.content and not message.reasoning_content and not message.server_tool_calls:
                continue
            item: dict = {"role": "assistant", "content": message.content}
            if include_reasoning:
                item["reasoning_content"] = message.reasoning_content or ""
            history.append(item)
        else:
            history.append({"role": message.role, "content": message.content})
    return history


def _get_or_create_lock(conversation_id: int) -> asyncio.Lock:
    """取出（必要时创建）会话锁；调用方负责在锁被占用时直接返回 409。"""
    return _conversation_locks.setdefault(conversation_id, asyncio.Lock())


def _release_lock(conversation_id: int, lock: asyncio.Lock) -> None:
    """释放锁；锁无人等待时把字典条目一并删除，避免字典随会话数无限增长。"""
    if lock.locked():
        lock.release()
    if _conversation_locks.get(conversation_id) is lock and not lock.locked():
        _conversation_locks.pop(conversation_id, None)


async def _next_chunk(iterator: AsyncIterator[dict]) -> object:
    """取下一个上游 chunk；迭代结束时返回哨兵值而不是抛异常。"""
    try:
        return await anext(iterator)
    except StopAsyncIteration:
        return _STREAM_FINISHED


async def _iter_with_ping(chunks: AsyncIterator[dict]) -> AsyncIterator[dict | None]:
    """在等待上游 chunk 的同时按间隔产出心跳。

    用 `asyncio.wait` 给「等待下一帧」加超时，超时即产出一个 `None`（由调用方写成
    ping 帧），然后继续等同一个未完成的任务——不取消它，避免打断上游迭代。
    """
    iterator = chunks.__aiter__()
    pending: asyncio.Task | None = None
    try:
        while True:
            if pending is None:
                pending = asyncio.ensure_future(_next_chunk(iterator))
            done, _ = await asyncio.wait({pending}, timeout=PING_INTERVAL_SECONDS)
            if not done:
                yield None
                continue
            task, pending = pending, None
            chunk = task.result()
            if chunk is _STREAM_FINISHED:
                return
            yield chunk
    finally:
        if pending is not None:
            pending.cancel()
            with contextlib.suppress(BaseException):
                await pending


async def _persist_assistant(
    db: AsyncSession,
    assistant: Message,
    conversation: Conversation,
    state: StreamState,
    finish_reason: str,
    title: str | None,
) -> None:
    """把本次生成的结果写回 assistant 行，并顺带更新会话标题与时间。"""
    assistant.content = state.content
    assistant.reasoning_content = state.reasoning or None
    assistant.sources = state.sources or None
    assistant.server_tool_calls = state.server_tool_calls or None
    assistant.usage = state.usage
    assistant.finish_reason = finish_reason
    if title is not None:
        conversation.title = title
    # 标题没变时 SQLAlchemy 不会发 UPDATE，这里显式刷新会话时间
    conversation.updated_at = datetime.now(UTC)
    await db.commit()


@router.post("/{conversation_id}/messages")
async def send_message(
    payload: ChatIn,
    conversation: Annotated[Conversation, Depends(get_owned_conversation)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> StreamingResponse:
    """发送一条消息并以 SSE 流式返回回答。

    校验（400）→ 会话锁（409）→ 落库用户消息 → 重建历史 → 建 assistant 占位行 → 流式生成。
    """
    content = payload.content.strip()
    if not content:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="消息内容不能为空")
    if len(content) > MAX_CONTENT_CHARS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"消息内容不能超过 {MAX_CONTENT_CHARS} 字",
        )

    lock = _get_or_create_lock(conversation.id)
    if lock.locked():
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="该会话正在生成中")
    await lock.acquire()

    try:
        # 是否首条用户消息必须在插入新消息之前判断（查询会先 autoflush）
        user_message_count = await db.scalar(
            select(func.count())
            .select_from(Message)
            .where(Message.conversation_id == conversation.id, Message.role == "user")
        )
        is_first_user_message = not user_message_count

        user_message = Message(
            conversation_id=conversation.id,
            role="user",
            content=content,
            model=payload.model,
            thinking=payload.thinking,
            web_search=payload.web_search,
        )
        db.add(user_message)

        rows = await db.scalars(
            select(Message)
            .where(Message.conversation_id == conversation.id)
            .order_by(Message.id)
        )
        history = build_history(list(rows), include_reasoning=payload.web_search)

        # 先落库 assistant 占位行：meta 帧需要它的 id，结束时再整体更新
        assistant = Message(
            conversation_id=conversation.id,
            role="assistant",
            content="",
            model=payload.model,
            thinking=payload.thinking,
            web_search=payload.web_search,
        )
        db.add(assistant)
        await db.commit()
    except BaseException:
        _release_lock(conversation.id, lock)
        raise

    title = None
    if is_first_user_message and conversation.title == DEFAULT_TITLE:
        title = content[:TITLE_MAX_CHARS]

    meta = {
        "conversation_id": conversation.id,
        "user_message_id": user_message.id,
        "assistant_message_id": assistant.id,
        "model": payload.model,
        "thinking": payload.thinking,
        "web_search": payload.web_search,
    }

    state = StreamState()
    finalized = False

    async def finalize() -> None:
        """收尾：落库已收到的内容并释放会话锁；重复调用只生效一次。

        正常结束、异常、客户端中途断开都会走到这里。除生成器自身的 finally
        外，响应对象的 `__call__` 也会调用它：客户端在第一个字节之前就断开时，
        生成器可能根本没开始迭代，finally 不会执行，锁会永远锁住该会话。
        """
        nonlocal finalized
        if finalized:
            return
        finalized = True
        # 截断或异常一律记为 aborted；已收到的内容照样落库
        finish_reason = "aborted" if state.truncated else (state.finish_reason or "aborted")
        try:
            # 客户端中途断开时生成器会被取消，落库需要挡住取消才能写完
            with anyio.CancelScope(shield=True):
                await _persist_assistant(
                    db, assistant, conversation, state, finish_reason, title
                )
        except Exception:  # noqa: BLE001 —— 落库失败不能再抛，否则锁没释放、请求悬空
            with contextlib.suppress(Exception):
                await db.rollback()
        finally:
            _release_lock(conversation.id, lock)

    async def event_stream() -> AsyncIterator[str]:
        """逐帧产出项目事件，并在收尾时统一落库、释放会话锁。

        事件契约（spec §6）：一条流**必然且只**以 `done` 或 `error` 其中之一收尾。
        `done` 只表示正常结束；任何异常、截断都必须补一帧 `error`，否则前端会
        永远停在“生成中”。已经收到的半截内容照常落库并标 `aborted`。
        客户端主动断开时不再补帧（没人接收了），但仍会落库与释放锁。
        """
        started_at = time.monotonic()
        done_sent = False
        try:
            yield frame("meta", meta)

            try:
                chunks = stream_chat(
                    history,
                    model=payload.model,
                    thinking=payload.thinking,
                    web_search=payload.web_search,
                )
                async for chunk in _iter_with_ping(chunks):
                    if chunk is None:
                        yield frame("ping", {})
                        continue
                    for event, event_payload in normalize_chunk(chunk, state):
                        if event == "done":
                            if done_sent:
                                continue
                            done_sent = True
                            # 归一化层没有时钟与库上下文：在此合并 elapsed_ms 与 title
                            event_payload = {
                                **event_payload,
                                "elapsed_ms": int((time.monotonic() - started_at) * 1000),
                                "title": title,
                            }
                        yield frame(event, event_payload)
                state.mark_stream_end()
                if state.truncated and not done_sent:
                    # 截断（含已收到部分内容的情况）：补 terminal event
                    yield frame(
                        "error",
                        {"code": "upstream_aborted", "message": "连接中断，回答未完成，请重试"},
                    )
            except UpstreamError as exc:
                if not done_sent:
                    yield frame(
                        "error",
                        {
                            "code": "upstream_error",
                            "message": f"上游服务异常（{exc.status_code}），请稍后重试",
                        },
                    )
            except Exception:  # noqa: BLE001 —— 任何生成期异常都必须转成事件而不是 500
                if not done_sent:
                    yield frame(
                        "error",
                        {"code": "internal_error", "message": "生成过程中出现异常，请稍后重试"},
                    )
        finally:
            await finalize()

    return FinalizingStreamingResponse(
        event_stream(),
        finalize=finalize,
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )
