"""SSE 对话端点集成测试：历史拼装、并发锁、事件帧与落库。

上游客户端 `stream_chat` 由测试用录制好的 fixture chunk 替换（异步生成器），
不发起任何网络请求。
"""

import asyncio
import json
from collections.abc import AsyncIterator
from pathlib import Path

import pytest
from sqlalchemy import select

from app.api import chat as chat_module
from app.deepseek.client import UpstreamError
from app.models import Message

FIXTURE = Path(__file__).parent / "fixtures" / "stream_basic.jsonl"


@pytest.fixture(autouse=True)
def clear_conversation_locks():
    """每个用例前后清空进程内会话锁。

    锁字典是模块级全局状态，而每个用例跑在独立事件循环上；
    一旦某个用例留下锁，下一个循环里复用它会导致死等。
    """
    chat_module._conversation_locks.clear()
    yield
    chat_module._conversation_locks.clear()


def load_chunks(*, keep_final: bool = True) -> list[dict]:
    """读取 fixture 中的上游 chunk（过滤 [DONE]；keep_final=False 时去掉末帧）。"""
    chunks = []
    for line in FIXTURE.read_text(encoding="utf-8").splitlines():
        if not line.strip() or line.strip() == "[DONE]":
            continue
        chunk = json.loads(line)
        if not keep_final and chunk["choices"][0].get("finish_reason"):
            continue
        chunks.append(chunk)
    return chunks


def parse_frames(text: str) -> list[tuple[str, dict]]:
    """把 SSE 响应文本解析为 (事件名, payload) 列表。"""
    frames: list[tuple[str, dict]] = []
    for block in text.split("\n\n"):
        if not block.strip():
            continue
        event = None
        data_lines = []
        for line in block.split("\n"):
            if line.startswith("event: "):
                event = line[len("event: ") :]
            elif line.startswith("data: "):
                data_lines.append(line[len("data: ") :])
        if event is not None:
            frames.append((event, json.loads("\n".join(data_lines))))
    return frames


def install_fake_upstream(
    monkeypatch,
    chunks: list[dict] | None = None,
    *,
    started: asyncio.Event | None = None,
    gate: asyncio.Event | None = None,
    error: Exception | None = None,
    delay: float = 0.0,
) -> list[dict]:
    """用 fixture chunk 替换 app.api.chat.stream_chat，并记录每次调用的入参。"""
    calls: list[dict] = []

    async def fake_stream(
        messages: list[dict], *, model: str, thinking: bool, web_search: bool
    ) -> AsyncIterator[dict]:
        calls.append(
            {
                "messages": messages,
                "model": model,
                "thinking": thinking,
                "web_search": web_search,
            }
        )
        if started is not None:
            started.set()
        if gate is not None:
            await gate.wait()
        if error is not None:
            raise error
        for chunk in load_chunks() if chunks is None else chunks:
            if delay:
                await asyncio.sleep(delay)
            yield chunk

    monkeypatch.setattr(chat_module, "stream_chat", fake_stream)
    return calls


def chat_body(content: str = "你好", **overrides) -> dict:
    """构造合法的对话请求体，可按需覆盖开关与模型。"""
    body = {
        "content": content,
        "model": "deepseek-flash",
        "thinking": False,
        "web_search": False,
    }
    body.update(overrides)
    return body


async def create_conversation(client) -> int:
    """通过接口新建会话并返回 id。"""
    resp = await client.post("/api/conversations")
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


async def register(client, username: str) -> None:
    """注册并登录一个用户（Cookie 写入客户端）。"""
    resp = await client.post(
        "/api/auth/register", json={"username": username, "password": "secret123"}
    )
    assert resp.status_code == 201, resp.text


async def load_messages(session, conversation_id: int) -> list[Message]:
    """从数据库重新读取会话内的全部消息（按 id 升序）。"""
    session.expire_all()
    result = await session.scalars(
        select(Message).where(Message.conversation_id == conversation_id).order_by(Message.id)
    )
    return list(result)


def make_message(
    role: str,
    content: str,
    reasoning: str | None = None,
    tool_calls: list | None = None,
) -> Message:
    """构造仅用于 build_history 的内存 Message（不落库）。"""
    return Message(
        conversation_id=1,
        role=role,
        content=content,
        reasoning_content=reasoning,
        server_tool_calls=tool_calls,
        model="deepseek-flash",
        thinking=False,
        web_search=False,
    )


def test_build_history_is_pure_and_shapes_messages():
    """build_history 是纯函数：不碰库、不改入参，用户消息只保留 role/content。"""
    messages = [
        make_message("user", "第一问"),
        make_message("assistant", "第一答", "思考一"),
        make_message("user", "第二问"),
    ]

    def snapshot() -> list[dict]:
        """记录三条消息的关键字段，用于比对 build_history 是否改动了入参。"""
        return [
            {"role": m.role, "content": m.content, "reasoning": m.reasoning_content}
            for m in messages
        ]

    before = snapshot()

    assert chat_module.build_history(messages, include_reasoning=False) == [
        {"role": "user", "content": "第一问"},
        {"role": "assistant", "content": "第一答"},
        {"role": "user", "content": "第二问"},
    ]
    # 入参对象未被修改
    assert snapshot() == before


def test_build_history_skips_truly_empty_assistant_rows():
    """正文、思考、工具调用全空的 assistant 占位行（上游一开始就失败）不进历史。"""
    messages = [
        make_message("user", "第一问"),
        make_message("assistant", "", None),
        make_message("user", "第二问"),
    ]

    history = chat_module.build_history(messages, include_reasoning=True)

    assert history == [
        {"role": "user", "content": "第一问"},
        {"role": "user", "content": "第二问"},
    ]


def test_build_history_keeps_tool_call_rows_with_empty_content():
    """带 server_tool_calls 的空正文行走真实上下文：必须保留，且仍带空 reasoning_content。"""
    calls = [{"index": 0, "calls": [{"type": "deepseek_web_search", "status": "completed"}]}]
    messages = [
        make_message("user", "第一问"),
        make_message("assistant", "", None, tool_calls=calls),
        make_message("user", "第二问"),
    ]

    history = chat_module.build_history(messages, include_reasoning=True)

    assert history == [
        {"role": "user", "content": "第一问"},
        {"role": "assistant", "content": "", "reasoning_content": ""},
        {"role": "user", "content": "第二问"},
    ]


async def test_blank_content_rejected_400(client, session, monkeypatch):
    """纯空格消息被拒（Review Focus 1）：不落库、不调用上游。"""
    calls = install_fake_upstream(monkeypatch)
    await register(client, "alice")
    conversation_id = await create_conversation(client)

    resp = await client.post(
        f"/api/conversations/{conversation_id}/messages", json=chat_body("   \n\t ")
    )

    assert resp.status_code == 400
    assert "内容" in resp.json()["detail"]
    assert calls == []
    assert await load_messages(session, conversation_id) == []


async def test_invalid_model_rejected_422(client, monkeypatch):
    """白名单外的模型返回 422，且不调用上游。"""
    calls = install_fake_upstream(monkeypatch)
    await register(client, "alice")
    conversation_id = await create_conversation(client)

    resp = await client.post(
        f"/api/conversations/{conversation_id}/messages", json=chat_body(model="gpt-4")
    )

    assert resp.status_code == 422
    assert calls == []


async def test_sse_emits_meta_then_content(client, monkeypatch):
    """响应的第一帧是 meta，随后出现 content，最后一帧是 done；响应头按要求设置。"""
    install_fake_upstream(monkeypatch)
    await register(client, "alice")
    conversation_id = await create_conversation(client)

    resp = await client.post(f"/api/conversations/{conversation_id}/messages", json=chat_body())

    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("text/event-stream")
    assert resp.headers["cache-control"] == "no-cache"
    assert resp.headers["x-accel-buffering"] == "no"

    frames = parse_frames(resp.text)
    names = [name for name, _ in frames]
    assert names[0] == "meta"
    assert "content" in names
    # 成功路径：恰好一帧 done，且没有 error
    assert names.count("done") == 1
    assert "error" not in names
    assert names[-1] == "done"

    meta = frames[0][1]
    assert meta["conversation_id"] == conversation_id
    assert meta["user_message_id"] > 0
    assert meta["assistant_message_id"] > 0
    assert meta["model"] == "deepseek-flash"
    assert meta["thinking"] is False
    assert meta["web_search"] is False

    contents = [payload["delta"] for name, payload in frames if name == "content"]
    assert "".join(contents) == "Hello"
    assert frames[-1][1]["elapsed_ms"] >= 0
    # 锁在流结束后被清理，不随会话数量增长而泄漏
    assert chat_module._conversation_locks == {}


async def test_assistant_message_persisted_with_reasoning(client, session, monkeypatch):
    """流结束后 assistant 行含正文、思考、来源、usage 与 finish_reason。"""
    install_fake_upstream(monkeypatch)
    await register(client, "alice")
    conversation_id = await create_conversation(client)

    resp = await client.post(f"/api/conversations/{conversation_id}/messages", json=chat_body())
    assert resp.status_code == 200

    messages = await load_messages(session, conversation_id)
    assert [message.role for message in messages] == ["user", "assistant"]
    assistant = messages[1]
    assert assistant.content == "Hello"
    assert assistant.reasoning_content.startswith("我先想一下")
    assert assistant.usage == {
        "prompt_tokens": 120,
        "completion_tokens": 45,
        "total_tokens": 165,
    }
    assert assistant.finish_reason == "stop"
    assert len(assistant.sources) == 2
    assert assistant.sources[0]["url"] == "https://example.com/news"


async def test_history_includes_reasoning_when_web_search_enabled(client, session, monkeypatch):
    """联网开启时历史 assistant 必须带 reasoning_content（spec §3.8 的 400 陷阱）。"""
    calls = install_fake_upstream(monkeypatch)
    await register(client, "alice")
    conversation_id = await create_conversation(client)
    session.add(
        Message(
            conversation_id=conversation_id,
            role="assistant",
            content="上一轮回答",
            reasoning_content="上一轮思考",
            model="deepseek-flash",
            thinking=True,
            web_search=True,
        )
    )
    await session.commit()

    resp = await client.post(
        f"/api/conversations/{conversation_id}/messages", json=chat_body(web_search=True)
    )

    assert resp.status_code == 200
    assert calls[0]["web_search"] is True
    history = calls[0]["messages"]
    assistant_items = [item for item in history if item["role"] == "assistant"]
    assert len(assistant_items) == 1
    assert assistant_items[0]["reasoning_content"] == "上一轮思考"
    assert assistant_items[0]["content"] == "上一轮回答"
    assert history[-1] == {"role": "user", "content": "你好"}


async def test_history_includes_empty_reasoning_when_stored_as_null(client, session, monkeypatch):
    """库里的 reasoning_content 为 NULL 时，联网开启仍要回传空字符串而不是省略该键。"""
    calls = install_fake_upstream(monkeypatch)
    await register(client, "alice")
    conversation_id = await create_conversation(client)
    session.add(
        Message(
            conversation_id=conversation_id,
            role="assistant",
            content="没有思考的回答",
            reasoning_content=None,
            model="deepseek-flash",
            thinking=False,
            web_search=False,
        )
    )
    await session.commit()

    resp = await client.post(
        f"/api/conversations/{conversation_id}/messages", json=chat_body(web_search=True)
    )

    assert resp.status_code == 200
    assistant_items = [item for item in calls[0]["messages"] if item["role"] == "assistant"]
    assert assistant_items[0]["reasoning_content"] == ""


async def test_history_omits_reasoning_when_web_search_disabled(client, session, monkeypatch):
    """联网关闭时历史里不得出现 reasoning_content 键。"""
    calls = install_fake_upstream(monkeypatch)
    await register(client, "alice")
    conversation_id = await create_conversation(client)
    session.add(
        Message(
            conversation_id=conversation_id,
            role="assistant",
            content="上一轮回答",
            reasoning_content="上一轮思考",
            model="deepseek-flash",
            thinking=True,
            web_search=False,
        )
    )
    await session.commit()

    resp = await client.post(
        f"/api/conversations/{conversation_id}/messages", json=chat_body(web_search=False)
    )

    assert resp.status_code == 200
    assert calls[0]["web_search"] is False
    assistant_items = [item for item in calls[0]["messages"] if item["role"] == "assistant"]
    assert len(assistant_items) == 1
    assert "reasoning_content" not in assistant_items[0]


async def test_history_omits_reasoning_when_thinking_on_but_web_search_off(
    client, session, monkeypatch
):
    """本轮 thinking=True 但 web_search=False：历史仍不得带 reasoning_content。

    决定回传与否的是本轮联网开关，而不是思考开关（spec §3.8）。
    """
    calls = install_fake_upstream(monkeypatch)
    await register(client, "alice")
    conversation_id = await create_conversation(client)
    session.add(
        Message(
            conversation_id=conversation_id,
            role="assistant",
            content="上一轮回答",
            reasoning_content="上一轮思考",
            model="deepseek-flash",
            thinking=True,
            web_search=False,
        )
    )
    await session.commit()

    resp = await client.post(
        f"/api/conversations/{conversation_id}/messages",
        json=chat_body(thinking=True, web_search=False),
    )

    assert resp.status_code == 200
    assert calls[0]["thinking"] is True
    assert calls[0]["web_search"] is False
    assistant_items = [item for item in calls[0]["messages"] if item["role"] == "assistant"]
    assert len(assistant_items) == 1
    assert "reasoning_content" not in assistant_items[0]


async def test_concurrent_send_returns_409(client, session, monkeypatch):
    """同一会话并发两次发送，第二次返回 409，且不产生重复消息（Review Focus 4）。"""
    gate = asyncio.Event()
    started = asyncio.Event()
    install_fake_upstream(monkeypatch, started=started, gate=gate)
    await register(client, "alice")
    conversation_id = await create_conversation(client)

    first = asyncio.create_task(
        client.post(f"/api/conversations/{conversation_id}/messages", json=chat_body("第一条"))
    )
    await asyncio.wait_for(started.wait(), timeout=5)

    # 加超时：锁失效时第二个请求会挂在生成中，应表现为测试失败而不是无限等待
    second = await asyncio.wait_for(
        client.post(f"/api/conversations/{conversation_id}/messages", json=chat_body("第二条")),
        timeout=5,
    )

    assert second.status_code == 409
    assert second.json()["detail"] == "该会话正在生成中"

    gate.set()
    first_resp = await asyncio.wait_for(first, timeout=5)
    assert first_resp.status_code == 200
    assert [name for name, _ in parse_frames(first_resp.text)][-1] == "done"

    messages = await load_messages(session, conversation_id)
    assert [message.role for message in messages] == ["user", "assistant"]
    assert messages[0].content == "第一条"
    # 结束后锁已释放，可再次发送
    assert chat_module._conversation_locks == {}


async def test_content_over_limit_rejected_400(client, monkeypatch):
    """超过 8000 字符的消息被拒（400），不调用上游。"""
    calls = install_fake_upstream(monkeypatch)
    await register(client, "alice")
    conversation_id = await create_conversation(client)

    resp = await client.post(
        f"/api/conversations/{conversation_id}/messages", json=chat_body("字" * 8001)
    )

    assert resp.status_code == 400
    assert "8000" in resp.json()["detail"]
    assert calls == []


async def test_ping_frames_are_emitted_while_waiting(client, monkeypatch):
    """上游两个 chunk 之间超过心跳间隔时，服务端插入 ping 帧（防止中间层断流）。"""
    monkeypatch.setattr(chat_module, "PING_INTERVAL_SECONDS", 0.01)
    install_fake_upstream(monkeypatch, delay=0.05)
    await register(client, "alice")
    conversation_id = await create_conversation(client)

    resp = await client.post(f"/api/conversations/{conversation_id}/messages", json=chat_body())

    assert resp.status_code == 200
    names = [name for name, _ in parse_frames(resp.text)]
    assert "ping" in names
    assert names[0] == "meta"
    assert names[-1] == "done"


async def test_other_users_conversation_404(client, monkeypatch):
    """访问他人会话返回 404“会话不存在”，不泄露存在性。"""
    calls = install_fake_upstream(monkeypatch)
    await register(client, "alice")
    conversation_id = await create_conversation(client)
    await register(client, "bob")

    resp = await client.post(f"/api/conversations/{conversation_id}/messages", json=chat_body())

    assert resp.status_code == 404
    assert resp.json()["detail"] == "会话不存在"
    assert calls == []


async def test_first_round_sets_conversation_title(client, session, monkeypatch):
    """首轮对话把默认标题替换为用户首条消息前 20 字，并在 done.title 中下发。"""
    install_fake_upstream(monkeypatch)
    await register(client, "alice")
    conversation_id = await create_conversation(client)
    long_content = "一二三四五六七八九十一二三四五六七八九十超出部分"

    resp = await client.post(
        f"/api/conversations/{conversation_id}/messages", json=chat_body(long_content)
    )

    assert resp.status_code == 200
    frames = parse_frames(resp.text)
    assert frames[-1][1]["title"] == long_content[:20]
    session.expire_all()
    conversation = await session.get(chat_module.Conversation, conversation_id)
    assert conversation.title == long_content[:20]


async def test_truncated_stream_persists_aborted(client, session, monkeypatch):
    """上游在 finish_reason 前断开：落库已收到的内容标 aborted，并以 error 收尾。

    契约：一条流必然且只以 done 或 error 之一结束。收到半截内容也不能省略
    error，否则前端会永远停在“生成中”。
    """
    install_fake_upstream(monkeypatch, load_chunks(keep_final=False))
    await register(client, "alice")
    conversation_id = await create_conversation(client)

    resp = await client.post(f"/api/conversations/{conversation_id}/messages", json=chat_body())

    assert resp.status_code == 200
    frames = parse_frames(resp.text)
    names = [name for name, _ in frames]
    assert "done" not in names
    assert names[-1] == "error"
    assert frames[-1][1]["code"] == "upstream_aborted"
    assert frames[-1][1]["message"]
    # 半截内容先送到了
    assert "content" in names

    assistant = (await load_messages(session, conversation_id))[1]
    assert assistant.content == "Hello"
    assert assistant.reasoning_content.startswith("我先想一下")
    # 截断发生在末帧之前，来源仍随 call_completed 收集并落库
    assert len(assistant.sources) == 2
    assert assistant.finish_reason == "aborted"


async def test_upstream_error_midstream_still_emits_error(client, session, monkeypatch):
    """中途出现异常且已收到部分内容：仍必须以 error 收尾，且半截内容落库。"""
    chunks = load_chunks(keep_final=False)

    async def fake_stream(messages, *, model, thinking, web_search):
        for chunk in chunks[:3]:
            yield chunk
        raise UpstreamError(502, "bad gateway")

    monkeypatch.setattr(chat_module, "stream_chat", fake_stream)
    await register(client, "alice")
    conversation_id = await create_conversation(client)

    resp = await client.post(f"/api/conversations/{conversation_id}/messages", json=chat_body())

    assert resp.status_code == 200
    frames = parse_frames(resp.text)
    names = [name for name, _ in frames]
    assert names[-1] == "error"
    assert frames[-1][1]["code"] == "upstream_error"
    assert names.count("error") == 1

    assistant = (await load_messages(session, conversation_id))[1]
    assert assistant.reasoning_content.startswith("我先想一下")
    assert assistant.finish_reason == "aborted"


async def test_error_cannot_follow_done(client, session, monkeypatch):
    """已发出 done 之后再抛异常，不得再补 error：一条流只有一帧 terminal event。"""
    chunks = load_chunks()

    async def fake_stream(messages, *, model, thinking, web_search):
        for chunk in chunks:
            yield chunk
        # 末帧（含 finish_reason）已经产出，上游随后继续出错
        raise UpstreamError(500, "late failure")

    monkeypatch.setattr(chat_module, "stream_chat", fake_stream)
    await register(client, "alice")
    conversation_id = await create_conversation(client)

    resp = await client.post(f"/api/conversations/{conversation_id}/messages", json=chat_body())

    assert resp.status_code == 200
    names = [name for name, _ in parse_frames(resp.text)]
    terminal = [name for name in names if name in ("done", "error")]
    assert terminal == ["done"]
    assert names.count("done") == 1

    assistant = (await load_messages(session, conversation_id))[1]
    assert assistant.finish_reason == "stop"
    assert assistant.content == "Hello"


async def test_truncated_stream_without_output_emits_error(client, session, monkeypatch):
    """上游一帧有效内容都没给就断开：下发 error 事件，assistant 行标 aborted。"""
    install_fake_upstream(monkeypatch, [])
    await register(client, "alice")
    conversation_id = await create_conversation(client)

    resp = await client.post(f"/api/conversations/{conversation_id}/messages", json=chat_body())

    assert resp.status_code == 200
    frames = parse_frames(resp.text)
    assert [name for name, _ in frames] == ["meta", "error"]
    assert frames[1][1]["code"] == "upstream_aborted"

    assistant = (await load_messages(session, conversation_id))[1]
    assert assistant.finish_reason == "aborted"
    assert assistant.content == ""


async def test_upstream_error_without_output_emits_error_event(client, session, monkeypatch):
    """上游一开始就失败：下发 meta + error 事件，assistant 行标 aborted 且内容为空。"""
    install_fake_upstream(monkeypatch, error=UpstreamError(500, "boom"))
    await register(client, "alice")
    conversation_id = await create_conversation(client)

    resp = await client.post(f"/api/conversations/{conversation_id}/messages", json=chat_body())

    assert resp.status_code == 200
    frames = parse_frames(resp.text)
    assert [name for name, _ in frames] == ["meta", "error"]
    assert frames[1][1]["code"] == "upstream_error"
    assert "sk-test" not in resp.text

    assistant = (await load_messages(session, conversation_id))[1]
    assert assistant.content == ""
    assert assistant.finish_reason == "aborted"


async def test_client_abort_midstream_persists_partial_and_releases_lock(
    client, session, monkeypatch
):
    """客户端中途断开（生成器被关闭）：落库已收到的内容、标 aborted、释放会话锁。"""
    install_fake_upstream(monkeypatch)
    await register(client, "alice")
    conversation_id = await create_conversation(client)
    conversation = await session.get(chat_module.Conversation, conversation_id)
    payload = chat_module.ChatIn(content="你好", model="deepseek-flash")

    response = await chat_module.send_message(payload, conversation, session)
    frames = []
    async for raw in response.body_iterator:
        frames.append(raw)
        # 收到 meta 与第一条 reasoning 后模拟浏览器关掉页面
        if len(frames) == 2:
            break
    await response.body_iterator.aclose()

    assert frames[0].startswith("event: meta\n")
    messages = await load_messages(session, conversation_id)
    assistant = messages[1]
    assert assistant.content == ""
    assert assistant.reasoning_content.startswith("我先想一下")
    assert assistant.finish_reason == "aborted"
    assert chat_module._conversation_locks == {}
    # 锁释放后可以重新发送
    again = await client.post(f"/api/conversations/{conversation_id}/messages", json=chat_body())
    assert again.status_code == 200


@pytest.mark.parametrize("spec_version", ["2.3", "2.4"])
async def test_disconnect_before_first_byte_still_releases_lock(
    client, session, monkeypatch, spec_version
):
    """客户端在流开始前就断开：收尾仍要落库并释放锁，否则会话会被永久锁死。

    uvicorn 发的是 `spec_version 2.3`，走 Starlette 的任务组分支；2.4 走单任务
    分支。两条分支都必须覆盖，否则测试可能在真实服务器上不成立。
    """
    install_fake_upstream(monkeypatch)
    await register(client, "alice")
    conversation_id = await create_conversation(client)
    conversation = await session.get(chat_module.Conversation, conversation_id)
    payload = chat_module.ChatIn(content="你好", model="deepseek-flash")
    response = await chat_module.send_message(payload, conversation, session)

    class DisconnectedError(Exception):
        """模拟向已断开的连接写数据。"""

    async def send(_message):
        raise DisconnectedError

    async def receive():
        return {"type": "http.disconnect"}

    # 直接驱动响应对象；第一帧发出前就模拟断开
    with pytest.raises(DisconnectedError):
        await response.__call__(
            {"type": "http", "asgi": {"spec_version": spec_version}, "method": "POST"},
            receive,
            send,
        )

    # 一次也没迭代到生成器，但锁与落库都必须已完成
    assert chat_module._conversation_locks == {}
    assistant = (await load_messages(session, conversation_id))[1]
    assert assistant.finish_reason == "aborted"
    assert assistant.content == ""


async def test_create_conversation_default_title(client):
    """新建会话返回 201 与默认标题“新对话”。"""
    await register(client, "alice")

    resp = await client.post("/api/conversations")

    assert resp.status_code == 201
    assert resp.json()["title"] == "新对话"
    assert resp.json()["id"] > 0


async def test_messages_of_other_user_conversation_404(client):
    """他人会话的历史消息同样返回 404。"""
    await register(client, "alice")
    conversation_id = await create_conversation(client)
    await register(client, "bob")

    resp = await client.get(f"/api/conversations/{conversation_id}/messages")

    assert resp.status_code == 404
    assert resp.json()["detail"] == "会话不存在"


async def test_messages_endpoint_returns_history_with_reasoning(client, session, monkeypatch):
    """历史消息接口升序返回，assistant 行带 reasoning_content、sources 与 usage。"""
    install_fake_upstream(monkeypatch)
    await register(client, "alice")
    conversation_id = await create_conversation(client)
    assert (
        await client.post(f"/api/conversations/{conversation_id}/messages", json=chat_body())
    ).status_code == 200

    resp = await client.get(f"/api/conversations/{conversation_id}/messages")

    assert resp.status_code == 200
    rows = resp.json()
    assert [row["role"] for row in rows] == ["user", "assistant"]
    assert rows[0]["content"] == "你好"
    assert rows[1]["reasoning_content"].startswith("我先想一下")
    assert rows[1]["sources"][0] == {
        "url": "https://example.com/news",
        "title": "示例新闻",
        "snippet": "这是一条示例摘要。",
        "site_name": "示例新闻站",
        "published_at": "2026-12-20T08:00:00+00:00",
    }
    assert rows[1]["usage"]["total_tokens"] == 165
    assert rows[1]["finish_reason"] == "stop"


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        # 上游偶尔给出没有 url 的来源行：不能因此拒绝整条历史
        (
            {"title": "没有链接的来源"},
            {
                "url": None,
                "title": "没有链接的来源",
                "snippet": None,
                "site_name": None,
                "published_at": None,
            },
        ),
        # published_at 可能是整数时间戳：转成字符串而不是 500
        (
            {"url": "https://example.com/a", "title": "整数时间戳", "published_at": 1766400000},
            {
                "url": "https://example.com/a",
                "title": "整数时间戳",
                "snippet": None,
                "site_name": None,
                "published_at": "1766400000",
            },
        ),
        # 上游多带的键必须被裁掉，不透传给前端
        (
            {"url": "https://example.com/b", "type": "url", "site_icon": "https://x/i.png"},
            {
                "url": "https://example.com/b",
                "title": None,
                "snippet": None,
                "site_name": None,
                "published_at": None,
            },
        ),
    ],
)
async def test_history_tolerates_malformed_sources(client, session, source, expected):
    """库里存了脏来源行时，历史接口仍返回 200，并把来源裁剪成契约五字段。"""
    await register(client, "alice")
    conversation_id = await create_conversation(client)
    session.add(
        Message(
            conversation_id=conversation_id,
            role="assistant",
            content="带脏来源的回答",
            reasoning_content=None,
            sources=[source],
            model="deepseek-flash",
            thinking=False,
            web_search=True,
        )
    )
    await session.commit()

    resp = await client.get(f"/api/conversations/{conversation_id}/messages")

    assert resp.status_code == 200, resp.text
    rows = resp.json()
    assert rows[-1]["sources"] == [expected]
