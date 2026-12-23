"""把上游 chunk 归一化为项目自有 SSE 事件（纯函数，便于单测）。"""

from dataclasses import dataclass, field

Event = tuple[str, dict]


@dataclass
class StreamState:
    """一条上游流在归一化过程中的累计状态。"""

    reasoning: str = ""
    content: str = ""
    sources: list[dict] = field(default_factory=list)
    annotations: list[dict] = field(default_factory=list)
    server_tool_calls: list[dict] = field(default_factory=list)
    finish_reason: str | None = None
    usage: dict | None = None
    # 流迭代结束时仍未见 finish_reason，说明上游在收尾前断开（截断）
    truncated: bool = False

    def mark_stream_end(self) -> None:
        """上游迭代正常结束后调用：未收到 finish_reason 即标记为截断。

        归一化层不擅自补 `done` 事件；Task 5 在迭代结束后检查 `truncated`，
        据此走 `error`/`aborted` 分支并落库已收到的部分内容。
        """
        if self.finish_reason is None:
            self.truncated = True


def _first_choice(chunk: dict) -> dict:
    """取 choices[0]；缺失或为空时返回空 dict，避免脏帧抛异常。"""
    choices = chunk.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        return {}
    return choices[0]


def _add_sources(state: StreamState, items: list) -> None:
    """把来源按 url 去重后并入 state.sources，保持出现顺序。"""
    seen = {source.get("url") for source in state.sources}
    for item in items:
        if not isinstance(item, dict):
            continue
        url = item.get("url")
        if url and url in seen:
            continue
        state.sources.append(item)
        seen.add(url)


def _page_item(call: dict) -> dict | None:
    """把 read_link 调用的 `page` 转成来源卡片条目（spec §6 允许 published_at）。"""
    page = call.get("page")
    if not isinstance(page, dict):
        return None
    url = page.get("url")
    if not url:
        return None
    item = {"url": url, "title": page.get("title") or url}
    if page.get("published_at"):
        item["published_at"] = page["published_at"]
    return item


def _collect_citations(state: StreamState, delta: dict) -> None:
    """收集 delta 中的 server_tool_calls 与 annotations 原始数据。"""
    calls = delta.get("server_tool_calls")
    if isinstance(calls, list):
        state.server_tool_calls.extend(calls)
        for step in calls:
            if not isinstance(step, dict):
                continue
            for call in step.get("calls") or []:
                if not isinstance(call, dict):
                    continue
                if call.get("sources"):
                    _add_sources(state, call["sources"])
                elif call.get("page"):
                    page_item = _page_item(call)
                    if page_item is not None:
                        _add_sources(state, [page_item])

    annotations = delta.get("annotations")
    if isinstance(annotations, list):
        state.annotations.extend(annotations)


def _annotation_items(state: StreamState) -> list[dict]:
    """把 url_citation 注解转换成来源卡片条目；其余类型忽略。"""
    items: list[dict] = []
    for annotation in state.annotations:
        if not isinstance(annotation, dict):
            continue
        if annotation.get("type") != "url_citation":
            continue
        citation = annotation.get("url_citation") or {}
        url = citation.get("url")
        if not url:
            continue
        items.append({"url": url, "title": citation.get("title") or url})
    return items


def _search_event(event: dict) -> Event | None:
    """把 server_tool_event 映射为 search 事件；未知类型不产出。"""
    event_type = event.get("type")
    call = event.get("call") or {}

    if event_type == "call_started":
        payload: dict = {"status": "started"}
        action = call.get("action") or {}
        if action.get("queries"):
            payload["queries"] = action["queries"]
        elif action.get("url"):
            # 契约（spec §6）只允许 {status, queries?, error?}：读链接开始时用空查询词表达
            payload["queries"] = []
        return ("search", payload)

    if event_type == "call_completed":
        payload = {"status": "completed"}
        if call.get("status") == "failed":
            error = call.get("error")
            if isinstance(error, dict):
                payload["error"] = error.get("message") or error.get("code") or "搜索失败"
            elif error:
                payload["error"] = str(error)
            else:
                payload["error"] = "搜索失败"
        return ("search", payload)

    # step_reasoning_done 等仅用于上游内部进度，不下发前端
    return None


def normalize_chunk(chunk: dict, state: StreamState) -> list[Event]:
    """处理一个上游 chunk：更新 state，并返回需要下发的 (事件名, payload) 列表。

    - delta.reasoning_content → reasoning，delta.content → content（空串不产出）
    - server_tool_event → search（started / completed）
    - 末帧（finish_reason 非空）先产出 sources（有来源时），再产出 done
    """
    events: list[Event] = []
    choice = _first_choice(chunk)
    delta = choice.get("delta") or {}

    reasoning = delta.get("reasoning_content")
    if isinstance(reasoning, str) and reasoning:
        state.reasoning += reasoning
        events.append(("reasoning", {"delta": reasoning}))

    content = delta.get("content")
    if isinstance(content, str) and content:
        state.content += content
        events.append(("content", {"delta": content}))

    _collect_citations(state, delta)

    server_tool_event = choice.get("server_tool_event")
    if isinstance(server_tool_event, dict):
        search_event = _search_event(server_tool_event)
        if search_event is not None:
            events.append(search_event)
        # 搜索/读链接完成时立即收集来源：搜索结果进 sources，读链接结果进 page
        # 末帧的 server_tool_calls 会重复同样的内容，按 url 去重合并
        if server_tool_event.get("type") == "call_completed":
            call = server_tool_event.get("call") or {}
            if isinstance(call.get("sources"), list):
                _add_sources(state, call["sources"])
            page_item = _page_item(call)
            if page_item is not None:
                _add_sources(state, [page_item])

    usage = chunk.get("usage")
    if isinstance(usage, dict):
        state.usage = usage

    finish_reason = choice.get("finish_reason")
    if finish_reason:
        state.finish_reason = finish_reason
        if not state.sources and state.annotations:
            _add_sources(state, _annotation_items(state))
        if state.sources:
            events.append(("sources", {"items": state.sources}))
        # 归一化层没有时钟与库上下文：done 只给出上游事实。
        # Task 5 必须在此 payload 上合并 elapsed_ms（自行计时）与 title（可覆盖此处 None）。
        events.append(
            ("done", {"finish_reason": finish_reason, "usage": state.usage, "title": None})
        )

    return events
