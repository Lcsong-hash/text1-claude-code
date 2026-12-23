import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useChatStore } from '../chatStore'

/** 等一帧 rAF，让合帧逻辑真正跑到。 */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

/** 构造一帧 SSE 文本。 */
function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
}

/** 用给定文本块拼一个流式响应。 */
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

const input = { content: '你好', model: 'deepseek-flash', thinking: false, webSearch: false }

describe('chatStore 流式合帧', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    useChatStore.setState({
      conversationId: 1,
      messages: [],
      streaming: false,
      loading: false,
      error: null,
      live: null,
    })
  })

  it('test_live_content_merges_through_raf_not_per_token', async () => {
    // 一整帧里塞 50 段增量：React 只应看到很少几次变化（合帧生效）
    const deltas = Array.from({ length: 50 }, (_, index) => frame('content', { delta: `${index},` }))
    const text = [
      frame('meta', { conversation_id: 1, assistant_message_id: 2 }),
      ...deltas,
      frame('done', { finish_reason: 'stop', usage: null, elapsed_ms: 5, title: null }),
    ].join('')
    vi.stubGlobal('fetch', vi.fn(async () => streamResponse([text])))

    let renders = 0
    const unsubscribe = useChatStore.subscribe(() => {
      renders += 1
    })

    await useChatStore.getState().send(input)
    unsubscribe()

    const state = useChatStore.getState()
    expect(state.streaming).toBe(false)
    expect(state.live).toBeNull()
    const assistant = state.messages.at(-1)
    expect(assistant?.role).toBe('assistant')
    // 内容完整：即使 mid-stream 被合帧，最终也不丢任何一段
    expect(assistant?.content).toBe(Array.from({ length: 50 }, (_, index) => `${index},`).join(''))
    // 50 段增量没有变成 50 次渲染
    expect(renders).toBeLessThan(30)
  })

  it('test_done_appends_assistant_message_and_clears_streaming', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        streamResponse([
          frame('meta', { conversation_id: 1, user_message_id: 11, assistant_message_id: 12 }),
          frame('reasoning', { delta: '想一想' }),
          frame('content', { delta: '# 标题' }),
          frame('sources', { items: [{ title: '来源甲' }] }),
          frame('done', { finish_reason: 'stop', usage: { total_tokens: 12 }, elapsed_ms: 5, title: '新标题' }),
        ]),
      ),
    )

    await useChatStore.getState().send(input)

    const state = useChatStore.getState()
    expect(state.streaming).toBe(false)
    expect(state.messages).toHaveLength(2)
    // 用户消息用后端 id 替换了乐观 id
    expect(state.messages[0]).toMatchObject({ id: 11, role: 'user', content: '你好' })
    expect(state.messages[1]).toMatchObject({
      role: 'assistant',
      // 收尾的助手消息带上 meta 里的真实 id（Task 8/9 会按它做键）
      id: 12,
      content: '# 标题',
      reasoning: '想一想',
      finishReason: 'stop',
      usage: { total_tokens: 12 },
      error: null,
    })
    // 来源字段全部可选，只有标题的条目也要保留
    expect(state.messages[1].sources).toEqual([{ title: '来源甲' }])
  })

  it('test_done_without_meta_keeps_local_id', async () => {
    // meta 缺失 assistant_message_id 时退回本地负数 id，但仍要能正常收尾
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        streamResponse([
          frame('meta', { conversation_id: 1 }),
          frame('content', { delta: '内容' }),
          frame('done', { finish_reason: 'stop', usage: null, elapsed_ms: 1, title: null }),
        ]),
      ),
    )

    await useChatStore.getState().send(input)

    const assistant = useChatStore.getState().messages.at(-1)
    expect(assistant?.content).toBe('内容')
    expect(assistant?.id).toBeLessThan(0)
  })

  it('test_stop_keeps_partial_content_and_marks_interrupted', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_path: string, init?: RequestInit) => {
        // 模拟浏览器：signal 中断时让响应体读取直接抛 AbortError
        const stream = new ReadableStream<Uint8Array>({
          start(streamController) {
            const encoder = new TextEncoder()
            streamController.enqueue(encoder.encode(frame('content', { delta: '半截回答' })))
            init?.signal?.addEventListener('abort', () => {
              streamController.error(new DOMException('已取消', 'AbortError'))
            })
          },
        })
        return new Response(stream, { status: 200 })
      }),
    )

    const pending = useChatStore.getState().send(input)
    // 等半截内容进入 buffer
    await nextFrame()

    const store = useChatStore.getState()
    expect(store.streaming).toBe(true)
    expect(store.live?.content).toBe('半截回答')

    useChatStore.getState().stop()
    await pending

    const state = useChatStore.getState()
    expect(state.streaming).toBe(false)
    expect(state.live).toBeNull()
    const assistant = state.messages.at(-1)
    expect(assistant).toMatchObject({
      role: 'assistant',
      content: '半截回答',
      interrupted: true,
      finishReason: 'aborted',
      error: null,
    })
  })

  it('test_eof_without_terminal_does_not_stay_streaming', async () => {
    // 服务端崩溃：流正常结束但只有 content，没有 done / error
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => streamResponse([frame('content', { delta: '断在半路' })])),
    )

    await useChatStore.getState().send(input)

    const state = useChatStore.getState()
    expect(state.streaming).toBe(false)
    expect(state.live).toBeNull()
    expect(state.messages.at(-1)).toMatchObject({
      role: 'assistant',
      content: '断在半路',
      interrupted: true,
    })
    expect(state.messages.at(-1)?.error).toContain('中断')
  })

  it('test_http_409_error_rolls_back_optimistic_user_message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ detail: '该会话正在生成中' }), {
            status: 409,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    )

    await useChatStore.getState().send(input)

    const state = useChatStore.getState()
    expect(state.streaming).toBe(false)
    expect(state.error).toBe('该会话正在生成中')
    // 请求根本没被接受：乐观插入的用户消息必须撤回，否则刷新后会“消失”
    expect(state.messages).toHaveLength(0)
  })

  it('test_error_event_ends_stream_with_message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        streamResponse([
          frame('content', { delta: '说到一半' }),
          frame('error', { code: 'upstream_error', message: '上游服务异常（500），请稍后重试' }),
        ]),
      ),
    )

    await useChatStore.getState().send(input)

    const state = useChatStore.getState()
    expect(state.streaming).toBe(false)
    expect(state.live).toBeNull()
    expect(state.messages.at(-1)).toMatchObject({
      content: '说到一半',
      error: '上游服务异常（500），请稍后重试',
      interrupted: false,
    })
  })

  it('test_switching_conversation_drops_old_stream_increments', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_path: string, init?: RequestInit) => {
        if (init?.method !== 'POST') {
          // 历史接口（GET）：返回空数组
          return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        // 生成接口：先给半截，再等测试放行后给 done
        const encoder = new TextEncoder()
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(encoder.encode(frame('content', { delta: '旧会话内容' })))
            await gate
            controller.enqueue(encoder.encode(frame('content', { delta: '迟到的增量' })))
            controller.enqueue(
              encoder.encode(frame('done', { finish_reason: 'stop', usage: null, elapsed_ms: 1, title: null })),
            )
            controller.close()
          },
        })
        return new Response(stream, { status: 200 })
      }),
    )

    const pending = useChatStore.getState().send(input)
    await nextFrame()

    // 用户切到另一个会话：旧流应被放弃，不能再往新界面写东西
    const opening = useChatStore.getState().openConversation(2)
    release()
    await Promise.all([pending, opening])

    const state = useChatStore.getState()
    expect(state.conversationId).toBe(2)
    expect(state.streaming).toBe(false)
    expect(state.live).toBeNull()
    expect(state.messages).toHaveLength(0)
  })
})
