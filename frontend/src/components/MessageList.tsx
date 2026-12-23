import { useEffect, useRef } from 'react'

import type { ChatMessage, LiveTurn } from '../store/chatStore'
import type { SourceItem } from '../api/stream'
import MarkdownView from './Markdown'
import ThinkingBlock from './ThinkingBlock'

interface MessageListProps {
  messages: ChatMessage[]
  /** 正在生成的那一轮；null 表示没有流在进行。 */
  live: LiveTurn | null
  /** 历史消息加载中。 */
  loading?: boolean
}

/** 来源占位：Task 8 会替换成站点名 + 标题 + 链接的完整卡片。 */
function SourcesPlaceholder({ items }: { items: SourceItem[] }) {
  if (items.length === 0) {
    return null
  }
  return (
    <div className="mt-4 border-t border-zinc-200 pt-3">
      <p className="text-xs text-zinc-400">来源 {items.length} 条</p>
      <ul className="mt-2 flex flex-wrap gap-2">
        {items.map((item, index) => (
          <li
            className="rounded-lg border border-zinc-200 px-2.5 py-1 text-xs text-zinc-500"
            key={`${item.url ?? item.title ?? '来源'}-${index}`}
          >
            {item.site_name || item.title || item.url || '未命名来源'}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** 搜索状态条：联网开关打开时出现在正文上方。 */
function SearchBar({ live }: { live: LiveTurn }) {
  if (!live.webSearch || !live.search) {
    return null
  }
  const { status, queries, error } = live.search
  const label = error
    ? `搜索失败：${error}`
    : status === 'started'
      ? '正在联网搜索…'
      : queries.length > 0
        ? `已搜索：${queries.join('、')}`
        : '搜索完成'

  return (
    <div className="mb-3 flex items-center gap-2 text-xs text-zinc-500">
      <span
        className={
          status === 'started' && !error
            ? 'size-1.5 animate-pulse rounded-full bg-accent'
            : 'size-1.5 rounded-full bg-zinc-300'
        }
        aria-hidden="true"
      />
      <span className={error ? 'text-red-500' : undefined}>{label}</span>
    </div>
  )
}

/** 用户气泡：右对齐、浅强调色底。 */
function UserBubble({ message }: { message: ChatMessage }) {
  return (
    <div className="flex justify-end py-3">
      <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-accent-soft px-4 py-2.5 text-[15px] leading-7 text-zinc-800">
        {message.content}
      </div>
    </div>
  )
}

/** 助手消息：左侧无气泡，按“思考块 → 正文 → 来源”纵向排列。 */
function AssistantBlock({
  message,
  streaming = false,
}: {
  message: Pick<
    ChatMessage,
    'content' | 'reasoning' | 'sources' | 'interrupted' | 'error' | 'finishReason'
  >
  streaming?: boolean
}) {
  // 停止生成：本轮标记 interrupted；从历史回看时后端只留下 finish_reason=aborted
  const stopped = message.interrupted || message.finishReason === 'aborted'
  return (
    <div className="py-3">
      {message.reasoning && <ThinkingBlock content={message.reasoning} streaming={streaming} />}

      {message.content ? (
        <MarkdownView isStreaming={streaming}>{message.content}</MarkdownView>
      ) : (
        streaming && (
          <p className="flex items-center gap-2 text-sm text-zinc-400">
            <span
              className="size-1.5 animate-pulse rounded-full bg-accent"
              aria-hidden="true"
            />
            正在生成…
          </p>
        )
      )}

      {message.error && (
        <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{message.error}</p>
      )}

      {stopped && !message.error && <p className="mt-2 text-xs text-zinc-400">已停止</p>}

      <SourcesPlaceholder items={message.sources} />
    </div>
  )
}

/** 消息流：只在内容变化时滚到底部，用户向上翻阅时不打断。 */
export default function MessageList({ messages, live, loading = false }: MessageListProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const pinnedRef = useRef(true)

  // 用户手动向上翻时暂停自动滚动，回到底部后恢复
  useEffect(() => {
    const container = containerRef.current
    if (!container) {
      return
    }
    function handleScroll() {
      if (!container) {
        return
      }
      const distance = container.scrollHeight - container.scrollTop - container.clientHeight
      pinnedRef.current = distance < 80
    }
    container.addEventListener('scroll', handleScroll)
    return () => container.removeEventListener('scroll', handleScroll)
  }, [])

  const lastContent = messages.at(-1)?.content
  const liveContent = live?.content
  const liveReasoning = live?.reasoning

  useEffect(() => {
    const container = containerRef.current
    if (!container || !pinnedRef.current) {
      return
    }
    // 直接改 scrollTop：jsdom 与非安全上下文里 scrollIntoView 不一定存在
    container.scrollTop = container.scrollHeight
  }, [messages.length, lastContent, liveContent, liveReasoning, loading])

  return (
    <div className="flex-1 overflow-y-auto" ref={containerRef}>
      <div className="mx-auto w-full max-w-[760px] px-4 py-6 sm:px-6">
        {loading && messages.length === 0 && (
          <p className="py-10 text-center text-sm text-zinc-400">正在加载消息…</p>
        )}

        {!loading && messages.length === 0 && !live && (
          <div className="py-24 text-center">
            <p className="text-lg font-medium text-zinc-700">开始一段新的对话</p>
            <p className="mt-2 text-sm text-zinc-400">
              在下方输入问题，可开启深度思考或联网搜索。
            </p>
          </div>
        )}

        {messages.map((message) =>
          message.role === 'user' ? (
            <UserBubble key={message.id} message={message} />
          ) : (
            <AssistantBlock key={message.id} message={message} />
          ),
        )}

        {live && (
          <div>
            <SearchBar live={live} />
            <AssistantBlock
              streaming
              message={{
                content: live.content,
                reasoning: live.reasoning,
                sources: live.sources,
                interrupted: false,
                error: live.error,
                finishReason: null,
              }}
            />
          </div>
        )}
      </div>
    </div>
  )
}
