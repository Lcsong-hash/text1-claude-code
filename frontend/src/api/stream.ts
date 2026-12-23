import { ApiError } from './client'
import { useAuthStore } from '../store/authStore'

/**
 * 项目自有 SSE 事件（spec §6）。
 * 只做类型声明：解析层不校验字段，脏数据一律丢弃，不让一帧坏包炸掉整条流。
 */

/** 建流后的第一帧：登记本轮消息 id 与参数。 */
export interface MetaEvent {
  conversation_id: number
  user_message_id: number
  assistant_message_id: number
  model: string
  thinking: boolean
  web_search: boolean
}

/** `reasoning` / `content` 的增量载荷。 */
export interface DeltaEvent {
  delta: string
}

/** 联网搜索的进度帧；读链接开始时 `queries` 为空数组。 */
export interface SearchEvent {
  status: 'started' | 'completed'
  queries?: string[]
  error?: string
}

/** 来源卡片：字段全部可选，读链接来源没有 `type` 键，前端不按类型过滤。 */
export interface SourceItem {
  url?: string | null
  title?: string | null
  snippet?: string | null
  site_name?: string | null
  published_at?: string | null
}

/** 流末尾的来源列表。 */
export interface SourcesEvent {
  items: SourceItem[]
}

/** 用量统计，上游缺失时为 null。 */
export interface UsageInfo {
  prompt_tokens?: number | null
  completion_tokens?: number | null
  total_tokens?: number | null
}

/** 正常结束帧。 */
export interface DoneEvent {
  finish_reason: string | null
  usage: UsageInfo | null
  elapsed_ms: number
  title: string | null
}

/** 异常结束帧；与 `done` 互斥，一条流只会有其中之一。 */
export interface ErrorEvent {
  code: string
  message: string
}

/** 解析出的一条事件；未知事件名保留原文，由上层决定是否忽略。 */
export interface StreamEvent {
  event: string
  data: unknown
}

/** 请求体，与后端 `ChatIn` 对应。 */
export interface ChatBody {
  content: string
  model: 'deepseek-flash' | 'deepseek-v4-pro'
  thinking: boolean
  web_search: boolean
}

/** 流异常结束（没有收到 done / error）时抛出，避免界面永远停在“生成中”。 */
export class StreamError extends Error {
  /** 便于上层分支的机器可读代码。 */
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'StreamError'
    this.code = code
  }
}

/** `parseSSE` 的返回值：完整帧 + 尚未闭合的残留文本。 */
export interface ParseResult {
  events: StreamEvent[]
  /** 下一块文本需要拼在它前面的残留部分（半帧）。 */
  rest: string
}

/** 帧分隔符：CRLF 与 LF 都允许，中间层转码时不会把流切断。 */
const FRAME_SEPARATOR_SOURCE = '\\r?\\n\\r?\\n'

/** 解析单帧：`event:` 取事件名，`data:` 可能多行，按换行拼接后整体 JSON.parse。 */
function parseFrame(raw: string): StreamEvent | null {
  let event = 'message'
  const dataLines: string[] = []

  for (const line of raw.split(/\r?\n/)) {
    if (!line || line.startsWith(':')) {
      // 空行与 SSE 注释（心跳常见）直接跳过
      continue
    }
    if (line.startsWith('event:')) {
      event = line.slice('event:'.length).trim()
      continue
    }
    if (line.startsWith('data:')) {
      // 规范规定冒号后只去掉一个空格，其余空格属于数据
      const value = line.slice('data:'.length)
      dataLines.push(value.startsWith(' ') ? value.slice(1) : value)
    }
  }

  if (dataLines.length === 0) {
    return null
  }

  try {
    return { event, data: JSON.parse(dataLines.join('\n')) as unknown }
  } catch {
    // 脏帧/截断帧：丢弃该帧，流继续（Review Focus 2 前端侧）
    return null
  }
}

/**
 * 把累计缓冲切成事件数组。
 *
 * 纯函数：不抛异常、不吞帧。返回的 `rest` 必须拼到下一块文本前面再解析，
 * 否则跨 chunk 的帧会丢。
 */
export function parseSSE(buffer: string): ParseResult {
  const events: StreamEvent[] = []
  let cursor = 0
  let match: RegExpExecArray | null
  // 每次调用新建正则：带 g 的正则有 lastIndex 状态，共享会互相污染
  const separator = new RegExp(FRAME_SEPARATOR_SOURCE, 'g')

  while ((match = separator.exec(buffer)) !== null) {
    const raw = buffer.slice(cursor, match.index)
    cursor = match.index + match[0].length
    const parsed = parseFrame(raw)
    if (parsed) {
      events.push(parsed)
    }
  }

  return { events, rest: buffer.slice(cursor) }
}

/** 从后端错误响应里取出中文 detail；非 JSON 时返回 null。 */
async function readErrorDetail(response: Response): Promise<string | null> {
  const text = await response.text()
  if (!text) {
    return null
  }
  try {
    const body = JSON.parse(text) as { detail?: unknown }
    return typeof body.detail === 'string' && body.detail.length > 0 ? body.detail : null
  } catch {
    return null
  }
}

/** 后端没给可读 detail 时的兜底中文提示。 */
function fallbackMessage(status: number): string {
  if (status === 401) {
    return '未登录'
  }
  if (status === 409) {
    return '该会话正在生成中'
  }
  return `请求失败（${status}）`
}

/** `streamChat` 的参数。 */
export interface StreamChatOptions {
  conversationId: number
  body: ChatBody
  /** 每解析出一条事件即回调；保证按到达顺序串行调用。 */
  onEvent: (event: StreamEvent) => void
  /** 由调用方持有，用于“停止生成”。 */
  signal?: AbortSignal
}

/** 终止事件：收到其中之一说明这条流已经完整结束。 */
function isTerminal(eventName: string): boolean {
  return eventName === 'done' || eventName === 'error'
}

/**
 * 发起一轮对话并逐条派发事件。
 *
 * 与 `api()` 的区别：响应体是流，不能整体读成 text，因此单独用 fetch + reader。
 * EOF 时若没收到 `done` / `error`（服务端崩溃、代理切断），抛 `StreamError`，
 * 让界面从“生成中”退出来并把已收到的半截内容留在原地。
 */
export async function streamChat({
  conversationId,
  body,
  onEvent,
  signal,
}: StreamChatOptions): Promise<void> {
  const response = await fetch(`/api/conversations/${conversationId}/messages`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(body),
    signal,
  })

  if (!response.ok) {
    const detail = (await readErrorDetail(response)) ?? fallbackMessage(response.status)
    if (response.status === 401) {
      // 与 client.ts 一致：清空本地用户后由路由守卫跳登录页
      useAuthStore.setState({ user: null })
    }
    throw new ApiError(response.status, detail)
  }

  if (!response.body) {
    throw new StreamError('stream_incomplete', '连接意外中断，回答未完成，请重试')
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let terminated = false

  /** 解析并派发缓冲里的完整帧。 */
  function drain(text: string): void {
    if (!text) {
      return
    }
    buffer += text
    const { events, rest } = parseSSE(buffer)
    buffer = rest
    for (const event of events) {
      if (isTerminal(event.event)) {
        terminated = true
      }
      onEvent(event)
    }
  }

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      // stream: true 让跨 chunk 的多字节字符不被截成乱码
      drain(decoder.decode(value, { stream: true }))
    }
  } catch (error) {
    // 主动停止：把 AbortError 原样抛给调用方，由它决定保留半截内容
    if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
      throw error
    }
    throw new StreamError('stream_broken', '连接中断，回答未完成，请重试')
  } finally {
    reader.releaseLock()
  }

  // 收尾时把解码器里剩余的字节冲出来，避免丢掉流末尾的半个字符
  drain(decoder.decode())
  // 代理可能吞掉最后一帧的结尾空行：补一个分隔符把残帧试着解析一次。
  // 截断的 JSON 会被 JSON.parse 拒绝并丢弃，因此这里不会凭空造出事件。
  drain('\n\n')

  if (!terminated) {
    throw new StreamError('stream_incomplete', '连接意外中断，回答未完成，请重试')
  }
}
