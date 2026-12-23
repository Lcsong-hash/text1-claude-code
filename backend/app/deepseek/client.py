"""DeepSeek 上游流式客户端（httpx）。"""

from collections.abc import AsyncIterator

import httpx

from app.config import settings
from app.deepseek.sse import iter_sse_lines

CHAT_COMPLETIONS_PATH = "/chat/completions"

# 联网搜索开启时声明的服务端工具；关闭时整个 tools 字段都不发送
WEB_SEARCH_TOOLS = [
    {"type": "deepseek_web_search"},
    {"type": "deepseek_read_url"},
]

# 流式响应可能持续很久：只限制建连（10 秒），不限制读取
STREAM_TIMEOUT = httpx.Timeout(None, connect=10.0)


class UpstreamError(Exception):
    """上游返回非 200 时抛出，携带状态码与响应体，便于调用方转成 error 事件。"""

    def __init__(self, status_code: int, body: str) -> None:
        self.status_code = status_code
        self.body = body
        super().__init__(f"上游返回 {status_code}：{body[:200]}")


def build_payload(
    messages: list[dict],
    *,
    model: str,
    thinking: bool,
    web_search: bool,
) -> dict:
    """构造发送给上游的请求体；开关关闭时不携带对应字段。"""
    payload: dict = {
        "model": model,
        "messages": messages,
        "stream": True,
        "thinking": {"type": "enabled" if thinking else "disabled"},
    }
    if web_search:
        payload["tools"] = [dict(tool) for tool in WEB_SEARCH_TOOLS]
    return payload


async def stream_chat(
    messages: list[dict],
    *,
    model: str,
    thinking: bool,
    web_search: bool,
) -> AsyncIterator[dict]:
    """请求上游并逐个产出原始 chunk dict（不含事件归一化）。

    鉴权头只在内存中构造，任何日志与异常信息都不得包含它。
    """
    payload = build_payload(messages, model=model, thinking=thinking, web_search=web_search)
    headers = {
        "Authorization": f"Bearer {settings.deepseek_api_key}",
        "Content-Type": "application/json",
    }
    url = f"{settings.deepseek_base_url.rstrip('/')}{CHAT_COMPLETIONS_PATH}"

    async with (
        httpx.AsyncClient(timeout=STREAM_TIMEOUT) as client,
        client.stream("POST", url, json=payload, headers=headers) as response,
    ):
        if response.status_code != 200:
            body = (await response.aread()).decode("utf-8", errors="replace")
            raise UpstreamError(response.status_code, body)
        async for chunk in iter_sse_lines(response):
            yield chunk
