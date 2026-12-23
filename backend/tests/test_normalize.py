"""上游 SSE 解析与事件归一化单元测试。

测试直接喂入录制好的上游 chunk（fixture），不引入任何 mock 上游客户端。
"""

import json
from pathlib import Path

import httpx

from app.deepseek.client import build_payload
from app.deepseek.normalize import StreamState, normalize_chunk
from app.deepseek.sse import iter_sse_lines

FIXTURE = Path(__file__).parent / "fixtures" / "stream_basic.jsonl"
READ_LINK_FIXTURE = Path(__file__).parent / "fixtures" / "stream_read_link.jsonl"


def load_fixture_lines(path: Path = FIXTURE) -> list[str]:
    """读取 fixture 的每一行原始 JSON 文本（含末行 [DONE]）。"""
    return [line for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def load_fixture_chunks(path: Path = FIXTURE) -> list[dict]:
    """读取 fixture 中的 chunk dict（自动过滤 [DONE] 行）。"""
    chunks = []
    for line in load_fixture_lines(path):
        if line.strip() == "[DONE]":
            continue
        chunks.append(json.loads(line))
    return chunks


def make_response(*frames: str) -> httpx.Response:
    """把若干条 SSE 帧拼成 httpx 响应，供 iter_sse_lines 读取。"""
    return httpx.Response(200, content="".join(f"{frame}\n\n" for frame in frames))


def find_chunk(fixture_chunks: list[dict], *, event_type: str | None = None) -> dict:
    """按 server_tool_event 类型从 fixture 中取出目标 chunk。"""
    for chunk in fixture_chunks:
        choice = chunk["choices"][0]
        event = choice.get("server_tool_event") or {}
        if event.get("type") == event_type:
            return chunk
    raise AssertionError(f"fixture 中缺少 server_tool_event={event_type} 的 chunk")


def final_chunk() -> dict:
    """返回 fixture 中带 finish_reason 的末帧。"""
    for chunk in load_fixture_chunks():
        if chunk["choices"][0].get("finish_reason"):
            return chunk
    raise AssertionError("fixture 中缺少末帧")


def test_fixture_is_complete():
    """fixture 必须覆盖角色首帧、思考、正文、工具事件、来源、usage 与 [DONE]。"""
    lines = load_fixture_lines()
    assert lines[-1].strip() == "[DONE]"
    chunks = load_fixture_chunks()
    assert any(chunk["choices"][0]["delta"].get("role") == "assistant" for chunk in chunks)
    assert any(chunk["choices"][0]["delta"].get("reasoning_content") for chunk in chunks)
    assert any(chunk["choices"][0]["delta"].get("content") for chunk in chunks)
    assert find_chunk(chunks, event_type="call_started")
    assert find_chunk(chunks, event_type="call_completed")
    assert final_chunk()["usage"]["total_tokens"] > 0


def test_content_delta_becomes_content_event():
    """正文增量映射为 content 事件。"""
    state = StreamState()
    chunk = {"choices": [{"delta": {"content": "Hello"}, "finish_reason": None}]}
    assert normalize_chunk(chunk, state) == [("content", {"delta": "Hello"})]
    assert state.content == "Hello"


def test_reasoning_delta_becomes_reasoning_event():
    """思考增量映射为 reasoning 事件，并与正文分开累计。"""
    state = StreamState()
    chunk = {
        "choices": [{"delta": {"reasoning_content": "让我想想"}, "finish_reason": None}]
    }
    assert normalize_chunk(chunk, state) == [("reasoning", {"delta": "让我想想"})]
    assert state.reasoning == "让我想想"
    assert state.content == ""


def test_call_started_emits_search_started():
    """call_started 映射为 search(started)，并带上查询词。"""
    state = StreamState()
    events = normalize_chunk(find_chunk(load_fixture_chunks(), event_type="call_started"), state)
    assert events == [
        (
            "search",
            {"status": "started", "queries": ["DeepSeek V4 最新发布", "DeepSeek V4 Pro 参数"]},
        )
    ]


def test_call_completed_emits_search_completed():
    """call_completed 映射为 search(completed)，失败时附带错误说明。"""
    state = StreamState()
    events = normalize_chunk(find_chunk(load_fixture_chunks(), event_type="call_completed"), state)
    assert events == [("search", {"status": "completed"})]

    failed = {
        "choices": [
            {
                "delta": {},
                "server_tool_event": {
                    "type": "call_completed",
                    "step": 0,
                    "call": {"status": "failed", "error": {"code": "timeout", "message": "超时"}},
                },
            }
        ]
    }
    failed_events = normalize_chunk(failed, StreamState())
    assert failed_events == [("search", {"status": "completed", "error": "超时"})]


def test_sources_event_collected_from_server_tool_calls():
    """含 sources 的 chunk 逐条收集，末帧产出 sources 事件且不重复。"""
    state = StreamState()
    normalize_chunk(find_chunk(load_fixture_chunks(), event_type="call_completed"), state)
    assert len(state.sources) == 2

    events = normalize_chunk(final_chunk(), state)
    # 末帧的 server_tool_calls 重复同样的来源，按 url 去重后仍为 2 条
    assert len(state.sources) == 2
    sources_events = [payload for name, payload in events if name == "sources"]
    assert len(sources_events) == 1
    # 断言具体字段值，避免自证式比较
    assert sources_events[0]["items"] == [
        {
            "type": "url",
            "url": "https://example.com/news",
            "title": "示例新闻",
            "snippet": "这是一条示例摘要。",
            "site_name": "示例新闻站",
            "published_at": "2026-12-20T08:00:00+00:00",
        },
        {
            "type": "url",
            "url": "https://example.org/report",
            "title": "示例报告",
            "snippet": "第二段摘要。",
            "site_name": "示例报告站",
            "published_at": "2026-12-19T02:30:00+00:00",
        },
    ]


def test_read_link_completion_becomes_source_item():
    """read_link 的 page 也必须变成来源卡片，否则联网读链接时来源区为空。"""
    state = StreamState()
    events = normalize_chunk(load_fixture_chunks(READ_LINK_FIXTURE)[0], state)
    assert events == [("search", {"status": "completed"})]
    assert state.sources == [
        {
            "url": "https://example.com/post",
            "title": "示例文章",
            "published_at": "2026-12-18",
        }
    ]

    # 末帧再出现同一 page 时按 url 去重，不重复添加
    final = {
        "choices": [
            {
                "delta": {
                    "server_tool_calls": [
                        {
                            "index": 0,
                            "calls": [
                                {
                                    "type": "deepseek_read_url",
                                    "status": "completed",
                                    "page": {
                                        "url": "https://example.com/post",
                                        "title": "示例文章",
                                        "published_at": "2026-12-18",
                                    },
                                }
                            ],
                        }
                    ]
                },
                "finish_reason": "stop",
            }
        ],
        "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
    }
    final_events = normalize_chunk(final, state)
    sources_payload = next(payload for name, payload in final_events if name == "sources")
    assert len(sources_payload["items"]) == 1


def test_read_link_started_uses_empty_queries_not_url():
    """read_link 的 call_started 只能带 status + queries（契约不允许 url 键）。"""
    state = StreamState()
    chunk = {
        "choices": [
            {
                "delta": {},
                "server_tool_event": {
                    "type": "call_started",
                    "step": 0,
                    "call": {"action": {"type": "read_link", "url": "https://example.com/post"}},
                },
            }
        ]
    }
    assert normalize_chunk(chunk, state) == [("search", {"status": "started", "queries": []})]


def test_annotations_become_sources_when_no_server_tool_calls():
    """没有 server_tool_calls 时，annotations 作为来源回退产出 sources 事件。"""
    state = StreamState()
    chunk = {
        "choices": [
            {
                "delta": {
                    "annotations": [
                        {
                            "type": "url_citation",
                            "url_citation": {
                                "url": "https://a.example.com/x",
                                "title": "标题甲",
                                "start_index": 0,
                                "end_index": 3,
                            },
                        },
                        {
                            "type": "url_citation",
                            "url_citation": {
                                "url": "https://b.example.com/y",
                                "title": "标题乙",
                                "start_index": 4,
                                "end_index": 8,
                            },
                        },
                    ]
                },
                "finish_reason": "stop",
            }
        ],
        "usage": {"prompt_tokens": 1, "completion_tokens": 2, "total_tokens": 3},
    }
    events = normalize_chunk(chunk, state)
    assert ("sources", {"items": [
        {"url": "https://a.example.com/x", "title": "标题甲"},
        {"url": "https://b.example.com/y", "title": "标题乙"},
    ]}) in events


def test_final_chunk_emits_done_with_usage():
    """末帧产出 done，携带 finish_reason、usage 与待调用方填充的 title。

    elapsed_ms 由 Task 5 盖章；断言只锁定必须存在的字段，允许后续追加键。
    """
    chunk = final_chunk()
    events = normalize_chunk(chunk, StreamState())
    done = [payload for name, payload in events if name == "done"]
    assert len(done) == 1
    payload = done[0]
    assert payload["finish_reason"] == "stop"
    assert payload["usage"] == {
        "prompt_tokens": 120,
        "completion_tokens": 45,
        "total_tokens": 165,
    }
    assert "title" in payload and payload["title"] is None


def test_final_chunk_without_sources_emits_no_sources():
    """没有任何来源时不得产出空的 sources 事件。"""
    chunk = {
        "choices": [{"delta": {}, "finish_reason": "stop"}],
        "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
    }
    events = normalize_chunk(chunk, StreamState())
    assert [name for name, _ in events] == ["done"]


def test_empty_delta_produces_no_event():
    """空 delta、空字符串增量、step_reasoning_done 都不产出事件。"""
    state = StreamState()
    for delta in ({}, {"content": ""}, {"reasoning_content": ""}, {"content": None}):
        chunk = {"choices": [{"delta": delta, "finish_reason": None}]}
        assert normalize_chunk(chunk, state) == []
    step_done = {
        "choices": [
            {
                "delta": {},
                "server_tool_event": {"type": "step_reasoning_done", "step": 0},
                "finish_reason": None,
            }
        ]
    }
    assert normalize_chunk(step_done, state) == []


async def test_dirty_line_is_skipped_by_iter_sse_lines():
    """坏帧与非 data 行被跳过，后续帧继续解析（Review Focus 2）。"""
    response = make_response(
        'data: {"choices":[{"delta":{"content":"你好"}}]}',
        "data: {bad",
        "",
        "event: message",
        "id: 42",
        'data: {"choices":[{"delta":{"content":"世界"}}]}',
        "data: [DONE]",
    )
    chunks = [chunk async for chunk in iter_sse_lines(response)]
    assert [chunk["choices"][0]["delta"]["content"] for chunk in chunks] == ["你好", "世界"]


async def test_iter_sse_lines_stops_at_done():
    """遇到 [DONE] 立即停止，其后的帧不再解析。"""
    response = make_response(
        'data: {"n": 1}',
        "data: [DONE]",
        'data: {"n": 2}',
    )
    chunks = [chunk async for chunk in iter_sse_lines(response)]
    assert chunks == [{"n": 1}]


async def test_full_stream_event_sequence():
    """整条 fixture 产出的项目事件序列固定为六条，内容可逐帧核对。"""
    response = make_response(*[f"data: {line}" for line in load_fixture_lines()])

    state = StreamState()
    events = []
    async for chunk in iter_sse_lines(response):
        events.extend(normalize_chunk(chunk, state))
    state.mark_stream_end()

    assert [name for name, _ in events] == [
        "reasoning",
        "content",
        "search",
        "search",
        "sources",
        "done",
    ]
    assert events[0][1]["delta"].startswith("我先想一下")
    assert events[1][1] == {"delta": "Hello"}
    assert events[2][1] == {
        "status": "started",
        "queries": ["DeepSeek V4 最新发布", "DeepSeek V4 Pro 参数"],
    }
    assert events[3][1] == {"status": "completed"}
    assert events[4][1]["items"][1]["url"] == "https://example.org/report"
    assert events[5][1]["finish_reason"] == "stop"
    assert state.truncated is False


async def test_full_stream_with_malformed_frame():
    """整条 fixture 流中插入坏帧后，归一化结果依然完整、可收尾。"""
    frames = []
    for index, line in enumerate(load_fixture_lines()):
        frames.append(f"data: {line}")
        if index == 2:
            frames.append("data: {bad")
    response = make_response(*frames)

    state = StreamState()
    events = []
    async for chunk in iter_sse_lines(response):
        events.extend(normalize_chunk(chunk, state))
    state.mark_stream_end()

    assert state.content == "Hello"
    assert state.reasoning.startswith("我先想一下")
    assert state.finish_reason == "stop"
    assert state.truncated is False
    assert len(state.sources) == 2
    assert [name for name, _ in events] == [
        "reasoning",
        "content",
        "search",
        "search",
        "sources",
        "done",
    ]


async def test_truncated_stream_is_observable_and_emits_no_done():
    """流在 finish_reason 之前结束：不伪造 done，但 state.truncated 必须为 True。"""
    lines = load_fixture_lines()
    # 去掉末帧（带 finish_reason 的那行）与 [DONE]，模拟上游中断
    truncated_lines = [
        line
        for line in lines
        if line.strip() != "[DONE]"
        and not json.loads(line)["choices"][0].get("finish_reason")
    ]
    assert len(truncated_lines) == len(lines) - 2

    response = make_response(*[f"data: {line}" for line in truncated_lines])
    state = StreamState()
    events = []
    async for chunk in iter_sse_lines(response):
        events.extend(normalize_chunk(chunk, state))

    # 迭代自然结束：调用方据此判定截断
    state.mark_stream_end()

    assert state.finish_reason is None
    assert state.truncated is True
    assert "done" not in [name for name, _ in events]
    assert state.content == "Hello"
    assert len(state.sources) == 2


def test_mark_stream_end_keeps_normal_stream_untouched():
    """已收到 finish_reason 的正常流不会被误判为截断。"""
    state = StreamState()
    normalize_chunk(final_chunk(), state)
    state.mark_stream_end()
    assert state.truncated is False


def test_build_payload_sends_tools_only_when_web_search_enabled():
    """联网开关决定是否携带 tools；思考开关始终显式为 enabled/disabled。"""
    messages = [{"role": "user", "content": "你好"}]
    off = build_payload(messages, model="deepseek-flash", thinking=False, web_search=False)
    assert off["thinking"] == {"type": "disabled"}
    assert "tools" not in off
    assert off["stream"] is True
    assert off["model"] == "deepseek-flash"

    on = build_payload(messages, model="deepseek-v4-pro", thinking=True, web_search=True)
    assert on["thinking"] == {"type": "enabled"}
    assert on["tools"] == [
        {"type": "deepseek_web_search"},
        {"type": "deepseek_read_url"},
    ]
