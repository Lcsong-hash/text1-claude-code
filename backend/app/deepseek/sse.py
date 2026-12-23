"""把上游 SSE 文本解析为 chunk dict 的迭代器。"""

import json
from collections.abc import AsyncIterator

import httpx

DONE_MARKER = "[DONE]"


async def iter_sse_lines(response: httpx.Response) -> AsyncIterator[dict]:
    """逐个解析上游 `data:` 帧为 dict，遇 `[DONE]` 停止。

    - 空行、`event:`、`id:` 等非 data 行直接跳过；
    - JSON 脏帧或截断帧捕获后继续（Review Focus 2），不让一帧坏数据炸掉整条流；
    - 只有 JSON 对象才算有效 chunk。

    注意：本迭代器不知道归一化状态。调用方在迭代自然结束后必须调用
    `StreamState.mark_stream_end()`，把"没收到 finish_reason 就断开"标记为截断。
    """
    async for raw_line in response.aiter_lines():
        line = raw_line.strip()
        if not line.startswith("data:"):
            continue
        data = line[len("data:") :].strip()
        if data == DONE_MARKER:
            return
        if not data:
            continue
        try:
            chunk = json.loads(data)
        except ValueError:
            continue
        if isinstance(chunk, dict):
            yield chunk
