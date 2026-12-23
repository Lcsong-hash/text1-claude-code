import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../client'
import { parseSSE, StreamError, streamChat } from '../stream'

/** 构造一帧 SSE 文本；eol 用来覆盖 CRLF 与 LF 两种换行。 */
function frame(event: string, data: unknown, eol = '\n'): string {
  return `event: ${event}${eol}data: ${JSON.stringify(data)}${eol}${eol}`
}

/** 用若干文本块拼出一个 200 流式响应。 */
function streamResponse(chunks: string[]): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk))
      }
      controller.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

/** 按字节切分，切点落在 needle 的第一个字节之后，用来模拟多字节字符被拆包。 */
function splitInsideChar(bytes: Uint8Array, needle: Uint8Array): [Uint8Array, Uint8Array] {
  outer: for (let start = 0; start + needle.length <= bytes.length; start += 1) {
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (bytes[start + offset] !== needle[offset]) {
        continue outer
      }
    }
    const cut = start + 1
    return [bytes.slice(0, cut), bytes.slice(cut)]
  }
  throw new Error('测试数据里找不到目标字符')
}

const encoder = new TextEncoder()

describe('parseSSE 分帧解析', () => {
  it('test_parse_single_frame', () => {
    const { events, rest } = parseSSE(frame('content', { delta: '你好' }))

    expect(events).toEqual([{ event: 'content', data: { delta: '你好' } }])
    expect(rest).toBe('')
  })

  it('test_parse_multiple_frames_in_one_chunk', () => {
    const chunk =
      frame('meta', { conversation_id: 1, assistant_message_id: 7 }) +
      frame('reasoning', { delta: '想一下' }) +
      frame('done', { finish_reason: 'stop', elapsed_ms: 12, title: null })

    const { events, rest } = parseSSE(chunk)

    expect(events.map((item) => item.event)).toEqual(['meta', 'reasoning', 'done'])
    expect(events[2].data).toMatchObject({ finish_reason: 'stop', elapsed_ms: 12 })
    expect(rest).toBe('')
  })

  it('test_parse_incomplete_frame_returns_rest', () => {
    const first = 'event: content\ndata: {"delta":"半截'
    const head = parseSSE(first)

    // 没有空行分隔：整段留给下一次拼接
    expect(head.events).toEqual([])
    expect(head.rest).toBe(first)

    const tail = parseSSE(`${head.rest}的回答"}\n\n`)

    expect(tail.events).toEqual([{ event: 'content', data: { delta: '半截的回答' } }])
    expect(tail.rest).toBe('')
  })

  it('test_parse_frame_split_mid_json_across_two_chunks', () => {
    const whole = frame('content', { delta: '分两次到达' })
    const cut = whole.indexOf('两次') + 2

    const first = parseSSE(whole.slice(0, cut))
    expect(first.events).toEqual([])

    const second = parseSSE(first.rest + whole.slice(cut))
    expect(second.events).toEqual([{ event: 'content', data: { delta: '分两次到达' } }])
  })

  it('test_dirty_json_frame_is_skipped', () => {
    const chunk =
      frame('content', { delta: '第一段' }) +
      'event: content\ndata: {oops\n\n' +
      frame('content', { delta: '第二段' })

    const { events } = parseSSE(chunk)

    // 一帧脏数据被丢弃，前后的正常帧照常产出（Review Focus 2 前端侧）
    expect(events).toEqual([
      { event: 'content', data: { delta: '第一段' } },
      { event: 'content', data: { delta: '第二段' } },
    ])
  })

  it('test_parse_is_pure_and_repeatable', () => {
    const chunk = frame('content', { delta: '同一份输入' })
    const first = parseSSE(chunk)
    const second = parseSSE(chunk)

    // 纯函数：同样的输入必须得到同样的结果（分隔符正则不能带跨调用的状态）
    expect(second).toEqual(first)
  })

  it('test_parse_multiline_data_and_comment_frames', () => {
    // data 分多行时按换行拼接；以冒号开头的注释帧（心跳）不产出事件
    const chunk = ': keep-alive\n\nevent: content\ndata: {"delta":\ndata: "多行"}\n\n'
    const { events, rest } = parseSSE(chunk)

    expect(events).toEqual([{ event: 'content', data: { delta: '多行' } }])
    expect(rest).toBe('')
  })

  it('test_crlf_and_lf_both_supported', () => {
    const crlf = parseSSE(frame('content', { delta: 'CRLF' }, '\r\n'))
    const lf = parseSSE(frame('content', { delta: 'LF' }, '\n'))

    expect(crlf.events).toEqual([{ event: 'content', data: { delta: 'CRLF' } }])
    expect(crlf.rest).toBe('')
    expect(lf.events).toEqual([{ event: 'content', data: { delta: 'LF' } }])
    expect(lf.rest).toBe('')
  })
})

describe('streamChat 读取流', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })

  it('test_stream_chat_posts_body_and_emits_events', async () => {
    const chunks = [
      frame('meta', { conversation_id: 3, assistant_message_id: 9 }),
      frame('content', { delta: '逐' }),
      frame('content', { delta: '字' }),
      frame('done', { finish_reason: 'stop', usage: null, elapsed_ms: 8, title: '标题' }),
    ]
    const fetchMock = vi.fn(async () => streamResponse(chunks))
    vi.stubGlobal('fetch', fetchMock)

    const received: { event: string; data: unknown }[] = []
    await streamChat({
      conversationId: 3,
      body: { content: '你好', model: 'deepseek-flash', thinking: false, web_search: false },
      onEvent: (event) => received.push(event),
    })

    expect(received.map((item) => item.event)).toEqual(['meta', 'content', 'content', 'done'])
    expect(received[1].data).toEqual({ delta: '逐' })

    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(path).toBe('/api/conversations/3/messages')
    expect(init.method).toBe('POST')
    expect(init.credentials).toBe('include')
    expect(new Headers(init.headers).get('Content-Type')).toContain('application/json')
    expect(JSON.parse(String(init.body))).toEqual({
      content: '你好',
      model: 'deepseek-flash',
      thinking: false,
      web_search: false,
    })
  })

  it('test_stream_chat_handles_multibyte_split_across_reads', async () => {
    const text =
      frame('content', { delta: '你好' }) +
      frame('done', { finish_reason: 'stop', usage: null, elapsed_ms: 3, title: null })
    const bytes = encoder.encode(text)
    const [head, tail] = splitInsideChar(bytes, encoder.encode('好'))

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(head)
        controller.enqueue(tail)
        controller.close()
      },
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, { status: 200 })))

    const deltas: string[] = []
    await streamChat({
      conversationId: 1,
      body: { content: '你好', model: 'deepseek-flash', thinking: false, web_search: false },
      onEvent: (event) => {
        if (event.event === 'content') {
          deltas.push((event.data as { delta: string }).delta)
        }
      },
    })

    // 一个汉字的 UTF-8 字节被拆进两个 chunk，流式解码后仍是完整字符
    expect(deltas).toEqual(['你好'])
  })

  it('test_stream_chat_eof_without_terminal_event_is_abnormal', async () => {
    // 服务端崩溃/代理切断：只有 meta 与半截正文，没有 done 也没有 error
    const fetchMock = vi.fn(async () =>
      streamResponse([
        frame('meta', { conversation_id: 1, assistant_message_id: 2 }),
        frame('content', { delta: '半截回答' }),
      ]),
    )
    vi.stubGlobal('fetch', fetchMock)

    const received: string[] = []
    const error: unknown = await streamChat({
      conversationId: 1,
      body: { content: '你好', model: 'deepseek-flash', thinking: false, web_search: false },
      onEvent: (event) => received.push(event.event),
    }).catch((err: unknown) => err)

    expect(error).toBeInstanceOf(StreamError)
    expect((error as StreamError).code).toBe('stream_incomplete')
    // 断言异常前的事件已送达，界面可以直接把半截内容留下
    expect(received).toEqual(['meta', 'content'])
  })

  it('test_stream_chat_http_error_throws_api_error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ detail: '该会话正在生成中' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )

    const error: unknown = await streamChat({
      conversationId: 1,
      body: { content: '你好', model: 'deepseek-flash', thinking: false, web_search: false },
      onEvent: () => undefined,
    }).catch((err: unknown) => err)

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(409)
    expect((error as ApiError).detail).toBe('该会话正在生成中')
  })

  it('test_stream_chat_abort_rejects_with_abort_error', async () => {
    const controller = new AbortController()
    const stream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(
          encoder.encode(frame('meta', { conversation_id: 1, assistant_message_id: 2 })),
        )
        controller.signal.addEventListener('abort', () => {
          streamController.error(new DOMException('己取消', 'AbortError'))
        })
      },
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, { status: 200 })))

    const error: unknown = await streamChat({
      conversationId: 1,
      body: { content: '你好', model: 'deepseek-flash', thinking: false, web_search: false },
      signal: controller.signal,
      onEvent: (event) => {
        // 收到首帧后立刻停止，模拟用户点“停止”
        if (event.event === 'meta') {
          controller.abort()
        }
      },
    }).catch((err: unknown) => err)

    expect((error as Error).name).toBe('AbortError')
  })
})
