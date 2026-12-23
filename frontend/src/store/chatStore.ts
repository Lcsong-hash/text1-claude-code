import { create } from 'zustand'

import { api, ApiError } from '../api/client'
import { StreamError, streamChat } from '../api/stream'
import type { ChatBody, DoneEvent, SourceItem, UsageInfo } from '../api/stream'
import { useConversationStore } from './conversationStore'

/** 页面上的消息；由历史接口或流式结果构造。 */
export interface ChatMessage {
  /** 后端消息 id；乐观插入的用户消息先用负数占位。 */
  id: number
  role: 'user' | 'assistant'
  content: string
  reasoning: string | null
  sources: SourceItem[]
  usage: UsageInfo | null
  finishReason: string | null
  model: string
  thinking: boolean
  webSearch: boolean
  createdAt?: string
  /** 用户点了“停止”，气泡底部显示“已停止”。 */
  interrupted?: boolean
  /** 本轮的错误提示；与正文分开渲染成红字。 */
  error?: string | null
}

/** 联网搜索的当前状态，供正文上方的状态条使用。 */
export interface SearchState {
  status: 'started' | 'completed'
  queries: string[]
  error?: string
}

/** 正在生成的那一轮：正文与思考都先写进运行态，合帧后由 MessageList 渲染。 */
export interface LiveTurn {
  model: string
  thinking: boolean
  webSearch: boolean
  content: string
  reasoning: string
  sources: SourceItem[]
  search: SearchState | null
  error: string | null
  interrupted: boolean
}

/**
 * 打开会话的结果。
 * - `ok`：历史已加载
 * - `not_found`：404（会话不存在或不属于当前用户），重试没有意义
 * - `error`：网络/5xx 等暂时性失败，后端恢复后可以重试
 * - `stale`：加载期间用户已经切走，调用方不要动当前会话的状态
 */
export type OpenConversationResult = 'ok' | 'not_found' | 'error' | 'stale'

/** 后端历史接口的消息形状（字段见 spec §7.2）。 */
interface MessageRow {
  id: number
  role: string
  content: string
  reasoning_content?: string | null
  sources?: SourceItem[] | null
  usage?: UsageInfo | null
  finish_reason?: string | null
  model: string
  thinking: boolean
  web_search: boolean
  created_at?: string
}

interface ChatState {
  /** 当前会话 id；null 表示还没选中任何会话。 */
  conversationId: number | null
  messages: ChatMessage[]
  /** 正在生成（决定按钮显示“停止”、开关置灰）。 */
  streaming: boolean
  /** 历史消息是否仍在加载。 */
  loading: boolean
  /** 本轮发不出去时的顶层错误（409 并发、网络异常等）。 */
  error: string | null
  /** 正在生成的那一轮；非生成态为 null。 */
  live: LiveTurn | null
  /** 切换到指定会话并加载历史；返回值供页面区分「打不开」的原因。 */
  openConversation: (conversationId: number) => Promise<OpenConversationResult>
  /** 发送一条消息；conversationId 必须已经确定。 */
  send: (input: {
    content: string
    model: string
    thinking: boolean
    webSearch: boolean
  }) => Promise<void>
  /** 用户点“停止”：中断流并保留已收到的内容。 */
  stop: () => void
  /** 清空当前会话（会话打不开时用）：保留 error 文案供页面展示。 */
  reset: () => void
}

/**
 * 一次生成的全部可变状态。
 * 增量先写进 `buffer`，再用 rAF 合帧写入 store——逐 token setState 会让
 * React 重渲染并重解析 Markdown，长回答直接卡死（spec §8.4）。
 */
interface RunState {
  controller: AbortController
  buffer: { content: string; reasoning: string }
  dirty: boolean
  rafId: number | null
  live: LiveTurn
  /** 已经落进消息数组或已被上层放弃：之后的任何回调都不再生效。 */
  settled: boolean
}

/** 乐观消息的本地 id：负数递减，保证与后端 id 不冲突，且用户/助手不重号。 */
let nextLocalId = -1

/** 分配一个本地临时 id（仅用于 React key 与替换/回滚定位）。 */
function localId(): number {
  const id = nextLocalId
  nextLocalId -= 1
  return id
}

/** 当前唯一有效的运行态；停止或被新会话顶替后置空。 */
let activeRun: RunState | null = null

/** 该运行态是否仍然是当前生效的那一个（旧流的回调据此自行退出）。 */
function isCurrent(run: RunState): boolean {
  return activeRun === run && !run.settled
}

/** 把 buffer 合帧写入 store；无变化时不触发渲染。 */
function flush(run: RunState): void {
  if (!isCurrent(run) || !run.dirty) {
    return
  }
  run.dirty = false
  run.live = {
    ...run.live,
    content: run.buffer.content,
    reasoning: run.buffer.reasoning,
  }
  useChatStore.setState({ live: run.live })
}

/** 用 rAF 合并同一帧内的多次增量，最多约 60fps。 */
function scheduleFlush(run: RunState): void {
  if (run.rafId !== null) {
    return
  }
  run.rafId = requestAnimationFrame(() => {
    run.rafId = null
    flush(run)
  })
}

/** 放弃当前运行态：中断请求，并让后续回调全部失效。 */
function abandonRun(): void {
  const run = activeRun
  activeRun = null
  if (!run) {
    return
  }
  run.settled = true
  if (run.rafId !== null) {
    cancelAnimationFrame(run.rafId)
    run.rafId = null
  }
  run.controller.abort()
}

/** 把历史接口的行转换成页面消息。 */
function toChatMessage(row: MessageRow): ChatMessage {
  return {
    id: row.id,
    role: row.role === 'assistant' ? 'assistant' : 'user',
    content: row.content,
    reasoning: row.reasoning_content ?? null,
    sources: row.sources ?? [],
    usage: row.usage ?? null,
    finishReason: row.finish_reason ?? null,
    model: row.model,
    thinking: row.thinking,
    webSearch: row.web_search,
    createdAt: row.created_at,
  }
}

/** 读取可为空的字符串字段：缺失或类型不对时返回 null。 */
function readNullableString(data: unknown, key: string): string | null {
  if (typeof data !== 'object' || data === null) {
    return null
  }
  const value = (data as Record<string, unknown>)[key]
  return typeof value === 'string' ? value : null
}

/** 读取事件载荷里的字符串字段，缺失时给兜底值。 */
function readString(data: unknown, key: string, fallback = ''): string {
  if (typeof data !== 'object' || data === null) {
    return fallback
  }
  const value = (data as Record<string, unknown>)[key]
  return typeof value === 'string' ? value : fallback
}

/** 从 `done` 事件里读用量；结构不对时按缺失处理，不让渲染崩掉。 */
function readUsage(data: unknown): UsageInfo | null {
  if (typeof data !== 'object' || data === null) {
    return null
  }
  return (data as DoneEvent).usage ?? null
}

/** 读取来源列表；字段全部可选，不按 type 过滤（读链接来源没有 type 键）。 */
function readSources(data: unknown): SourceItem[] {
  if (typeof data !== 'object' || data === null) {
    return []
  }
  const items = (data as { items?: unknown }).items
  if (!Array.isArray(items)) {
    return []
  }
  return items.filter((item): item is SourceItem => typeof item === 'object' && item !== null)
}

/** 读取搜索状态帧；status 不合法时忽略整帧。 */
function readSearch(data: unknown): SearchState | null {
  if (typeof data !== 'object' || data === null) {
    return null
  }
  const raw = data as { status?: unknown; queries?: unknown; error?: unknown }
  if (raw.status !== 'started' && raw.status !== 'completed') {
    return null
  }
  return {
    status: raw.status,
    queries: Array.isArray(raw.queries)
      ? raw.queries.filter((item): item is string => typeof item === 'string')
      : [],
    error: typeof raw.error === 'string' ? raw.error : undefined,
  }
}

export const useChatStore = create<ChatState>()((set, get) => ({
  conversationId: null,
  messages: [],
  streaming: false,
  loading: false,
  error: null,
  live: null,

  async openConversation(conversationId) {
    // 切换会话前先放弃上一轮：旧流的增量绝不能写进新会话的界面
    abandonRun()
    set({
      conversationId,
      messages: [],
      streaming: false,
      loading: true,
      error: null,
      live: null,
    })
    try {
      const rows = await api<MessageRow[]>(`/api/conversations/${conversationId}/messages`)
      // 请求期间用户可能又切走了：只接受仍然属于当前会话的结果
      if (get().conversationId !== conversationId) {
        return 'stale'
      }
      set({ messages: Array.isArray(rows) ? rows.map(toChatMessage) : [] })
      return 'ok'
    } catch (err) {
      if (get().conversationId !== conversationId) {
        return 'stale'
      }
      // 只有后端给的 detail 才适合直接展示；网络层的 "Failed to fetch" 之类
      // 是英文报错，统一换成中文提示
      set({
        error: err instanceof ApiError ? err.detail : '网络异常，请稍后重试',
      })
      return err instanceof ApiError && err.status === 404 ? 'not_found' : 'error'
    } finally {
      if (get().conversationId === conversationId) {
        set({ loading: false })
      }
    }
  },

  async send({ content, model, thinking, webSearch }) {
    const conversationId = get().conversationId
    const text = content.trim()
    if (!conversationId || get().streaming || !text) {
      return
    }

    abandonRun()

    // 用户消息乐观上屏：先给本地 id，meta 到达后换成后端 id
    const optimisticId = localId()
    let userMessageId = optimisticId
    // 助手消息只在收尾时进数组：meta 给了真实 id 就用它，否则退回本地 id
    let assistantMessageId: number | null = null
    let terminal = false

    const run: RunState = {
      controller: new AbortController(),
      buffer: { content: '', reasoning: '' },
      dirty: false,
      rafId: null,
      live: {
        model,
        thinking,
        webSearch,
        content: '',
        reasoning: '',
        sources: [],
        search: null,
        error: null,
        interrupted: false,
      },
      settled: false,
    }
    activeRun = run

    set((state) => ({
      streaming: true,
      error: null,
      live: run.live,
      messages: [
        ...state.messages,
        {
          id: optimisticId,
          role: 'user',
          content: text,
          reasoning: null,
          sources: [],
          usage: null,
          finishReason: null,
          model,
          thinking,
          webSearch,
        },
      ],
    }))

    /** 把本轮结果落进消息数组并退出生成态；重复调用只生效一次。 */
    function settle(patch: {
      finishReason: string | null
      usage: UsageInfo | null
      interrupted: boolean
      error: string | null
    }): void {
      if (run.settled) {
        return
      }
      run.settled = true
      if (run.rafId !== null) {
        cancelAnimationFrame(run.rafId)
        run.rafId = null
      }
      if (activeRun === run) {
        activeRun = null
      }
      // 最终内容直接取 buffer：待执行的合帧已取消，不能再依赖它写入
      const assistant: ChatMessage = {
        id: assistantMessageId ?? localId(),
        role: 'assistant',
        content: run.buffer.content,
        reasoning: run.buffer.reasoning || null,
        sources: run.live.sources,
        usage: patch.usage,
        finishReason: patch.finishReason,
        model,
        thinking,
        webSearch,
        interrupted: patch.interrupted,
        error: patch.error,
      }
      set((state) => ({
        messages: [...state.messages, assistant],
        streaming: false,
        live: null,
      }))
    }

    const body: ChatBody = {
      content: text,
      model: model as ChatBody['model'],
      thinking,
      web_search: webSearch,
    }

    try {
      await streamChat({
        conversationId,
        body,
        signal: run.controller.signal,
        onEvent: ({ event, data }) => {
          // 旧运行态（已切会话/已放弃）直接丢弃事件
          if (run.settled) {
            return
          }

          switch (event) {
            case 'meta': {
              const row = data as {
                user_message_id?: unknown
                assistant_message_id?: unknown
              }
              if (typeof row.assistant_message_id === 'number') {
                assistantMessageId = row.assistant_message_id
              }
              if (typeof row.user_message_id === 'number') {
                userMessageId = row.user_message_id
                // 用后端真实 id 替换乐观 id，避免后续操作拿到负数 id
                set((state) => ({
                  messages: state.messages.map((item) =>
                    item.id === optimisticId ? { ...item, id: userMessageId } : item,
                  ),
                }))
              }
              break
            }
            case 'reasoning':
              run.buffer.reasoning += readString(data, 'delta')
              run.dirty = true
              scheduleFlush(run)
              break
            case 'content':
              run.buffer.content += readString(data, 'delta')
              run.dirty = true
              scheduleFlush(run)
              break
            case 'search': {
              const search = readSearch(data)
              if (search) {
                run.live = { ...run.live, search }
                useChatStore.setState({ live: run.live })
              }
              break
            }
            case 'sources': {
              run.live = { ...run.live, sources: readSources(data) }
              useChatStore.setState({ live: run.live })
              break
            }
            case 'done': {
              terminal = true
              settle({
                finishReason: readNullableString(data, 'finish_reason'),
                usage: readUsage(data),
                interrupted: false,
                error: null,
              })
              // 首轮对话后端会自动起标题：同步到会话栏，避免还显示“新对话”
              const title = readString(data, 'title', '')
              if (title) {
                useConversationStore.getState().applyTitle(conversationId, title)
              }
              break
            }
            case 'error': {
              terminal = true
              const message =
                readString(data, 'message', '') || '生成失败，请稍后重试'
              settle({
                // 与后端落库保持一致：生成期出错也记为 aborted
                finishReason: 'aborted',
                usage: null,
                interrupted: false,
                error: message,
              })
              break
            }
            default:
              // ping 与未知事件一律忽略
              break
          }
        },
      })

      if (!terminal) {
        // 兜底：正常返回却没有终止事件，绝不能停在“生成中”
        settle({
          finishReason: 'aborted',
          usage: null,
          interrupted: true,
          error: '连接意外中断，回答未完成，请重试',
        })
      }
    } catch (err) {
      if (run.settled) {
        return
      }
      if (run.controller.signal.aborted) {
        // 用户主动停止：保留已收到的内容并标记“已停止”
        settle({ finishReason: 'aborted', usage: null, interrupted: true, error: null })
        return
      }
      if (err instanceof StreamError) {
        // EOF 没有终止事件：同样是异常结束，保留半截内容并提示
        settle({
          finishReason: 'aborted',
          usage: null,
          interrupted: true,
          error: err.message,
        })
        return
      }
      // HTTP 层错误（401/409/422…）：消息没落库，撤回乐观上屏的那条用户消息
      activeRun = null
      run.settled = true
      const message = err instanceof Error ? err.message : '发送失败，请稍后重试'
      const keepUser = userMessageId !== optimisticId
      set((state) => ({
        streaming: false,
        live: null,
        error: message,
        messages: keepUser
          ? state.messages
          : state.messages.filter((item) => item.id !== optimisticId),
      }))
    }
  },

  reset() {
    abandonRun()
    set({ conversationId: null, messages: [], streaming: false, loading: false, live: null })
  },

  stop() {
    const run = activeRun
    if (!run) {
      return
    }
    // 只中断请求；收尾（保留半截内容、标记已停止）由 send 的 catch 负责
    run.controller.abort()
  },
}))
