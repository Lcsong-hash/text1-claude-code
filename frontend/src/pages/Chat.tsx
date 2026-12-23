import { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'

import Composer from '../components/Composer'
import MessageList from '../components/MessageList'
import type { ModelId } from '../lib/models'
import { useAuthStore } from '../store/authStore'
import { useChatStore } from '../store/chatStore'
import { useConversationStore } from '../store/conversationStore'

/** 会话默认标题，与后端一致。 */
const DEFAULT_TITLE = '新对话'

/** 从 `?c=` 里解析会话 id；非法值按“未选中”处理。 */
function parseConversationId(raw: string | null): number | null {
  if (!raw) {
    return null
  }
  const id = Number(raw)
  return Number.isInteger(id) && id > 0 ? id : null
}

/**
 * 聊天主页：左侧会话栏 + 中间消息流 + 底部输入区。
 * 选中的会话写在 `?c=<id>` 里，刷新后可以恢复。
 * 完整的会话管理（重命名/删除）由 Task 9 的 Sidebar 接管，这里只做新建/选择。
 */
export default function Chat() {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const user = useAuthStore((state) => state.user)
  const logout = useAuthStore((state) => state.logout)

  const conversations = useConversationStore((state) => state.items)
  const conversationsLoading = useConversationStore((state) => state.loading)
  const loadConversations = useConversationStore((state) => state.load)
  const createConversation = useConversationStore((state) => state.create)
  const ensureKnown = useConversationStore((state) => state.ensureKnown)
  const removeProvisional = useConversationStore((state) => state.removeProvisional)

  const messages = useChatStore((state) => state.messages)
  const live = useChatStore((state) => state.live)
  const streaming = useChatStore((state) => state.streaming)
  const messagesLoading = useChatStore((state) => state.loading)
  const chatError = useChatStore((state) => state.error)
  const activeId = useChatStore((state) => state.conversationId)
  const openConversation = useChatStore((state) => state.openConversation)
  const send = useChatStore((state) => state.send)
  const stop = useChatStore((state) => state.stop)
  const resetChat = useChatStore((state) => state.reset)

  const [sending, setSending] = useState(false)
  const queryId = parseConversationId(searchParams.get('c'))
  // 打不开的 id 只尝试一次：否则「openConversation 失败 → reset → effect 再跑」
  // 会变成无限重试，界面和测试都停不下来
  const failedIdRef = useRef<number | null>(null)

  // 首屏拉会话列表；列表接口尚未实现时静默失败，不影响本次新建的会话
  useEffect(() => {
    void loadConversations()
  }, [loadConversations])

  // URL 是选中状态的唯一来源：`?c=` 变化就切会话
  useEffect(() => {
    if (queryId === null || queryId === activeId || failedIdRef.current === queryId) {
      return
    }
    // 只有加载成功才把未知会话补进列表。`?c=` 完全可能是不存在或别人的 id，
    // 先插条目会让会话栏与顶栏留下一条永远打不开的“新对话”幽灵项。
    void (async () => {
      const ok = await openConversation(queryId)
      if (ok) {
        failedIdRef.current = null
        ensureKnown(queryId, DEFAULT_TITLE)
        return
      }
      failedIdRef.current = queryId
      // 打不开：撤掉占位条目，并把 URL 退回到“未选中”状态，
      // 否则刷新会一直重试，发送也会一直打到这个不存在的会话上
      removeProvisional(queryId)
      resetChat()
      setSearchParams({}, { replace: true })
    })()
  }, [
    queryId,
    activeId,
    openConversation,
    ensureKnown,
    removeProvisional,
    resetChat,
    setSearchParams,
  ])

  const activeConversation = conversations.find((item) => item.id === (queryId ?? activeId))

  async function handleLogout() {
    await logout()
    navigate('/login', { replace: true })
  }

  /** 选中会话：写 URL，由上面的 effect 负责加载消息。 */
  function selectConversation(id: number) {
    setSearchParams({ c: String(id) }, { replace: false })
  }

  async function handleCreate() {
    try {
      const conversation = await createConversation()
      selectConversation(conversation.id)
    } catch {
      // 新建失败时保持当前界面；用户可以直接在空会话里发送（会自动新建）
    }
  }

  /** 发送：还没有会话时先建一个，保证消息有落点。返回 false 时输入框保留原文。 */
  async function handleSend(input: {
    content: string
    model: ModelId
    thinking: boolean
    webSearch: boolean
  }): Promise<boolean> {
    if (sending || streaming) {
      return false
    }
    setSending(true)
    try {
      let conversationId = activeId
      if (conversationId === null) {
        const conversation = await createConversation()
        conversationId = conversation.id
        // 先切 store 再写 URL：URL 变化触发的 effect 看到 activeId 已同步，不会重复拉历史
        await openConversation(conversation.id)
        selectConversation(conversation.id)
      }
      await send(input)
      // HTTP 错误（409/422/网络）由 chatStore 记进 error；发送被接受时没有顶层错误
      return useChatStore.getState().error === null
    } catch (error) {
      // create 失败等异常：提示一句，不把用户输入吞掉
      console.error('发送消息失败', error)
      return false
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="flex h-dvh overflow-hidden bg-zinc-50">
      {/* 左侧会话栏：常规 260px；窄屏收窄到 168px（仍保留列表，否则选不到会话） */}
      <aside className="flex w-[168px] shrink-0 flex-col border-r border-zinc-200 bg-white/70 sm:w-[260px]">
        <div className="flex items-center gap-2.5 px-3 py-4 sm:px-4">
          <span className="flex size-8 items-center justify-center rounded-lg bg-accent text-sm font-semibold text-white">
            深
          </span>
          <span className="text-sm font-medium text-zinc-800">DeepSeek 对话</span>
        </div>

        <div className="px-2 sm:px-3">
          <button
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-zinc-300 px-3 py-2 text-sm text-zinc-600 transition hover:border-accent/50 hover:text-accent"
            type="button"
            onClick={handleCreate}
          >
            <span aria-hidden="true">＋</span> 新建对话
          </button>
        </div>

        <nav className="mt-3 flex-1 space-y-0.5 overflow-y-auto px-2 pb-3">
          {conversationsLoading && conversations.length === 0 && (
            <p className="px-2 py-3 text-xs text-zinc-400">正在加载会话…</p>
          )}

          {!conversationsLoading && conversations.length === 0 && (
            <p className="px-2 py-3 text-xs text-zinc-400">还没有会话，点上方新建一个。</p>
          )}

          {conversations.map((conversation) => {
            const active = conversation.id === (queryId ?? activeId)
            return (
              <button
                key={conversation.id}
                className={`w-full truncate rounded-lg px-3 py-2 text-left text-sm transition ${
                  active
                    ? 'bg-accent-soft font-medium text-accent'
                    : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900'
                }`}
                type="button"
                title={conversation.title}
                onClick={() => selectConversation(conversation.id)}
              >
                {conversation.title || DEFAULT_TITLE}
              </button>
            )
          })}
        </nav>

        <div className="flex items-center justify-between border-t border-zinc-200 px-4 py-3 text-sm">
          {/* min-w-0 让 truncate 生效，窄栏下长用户名不会撑破布局 */}
          <span className="min-w-0 truncate text-zinc-500">{user?.username}</span>
          <button
            className="rounded-md px-2 py-1 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900"
            type="button"
            onClick={handleLogout}
          >
            退出
          </button>
        </div>
      </aside>

      {/* 右侧对话区 */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-zinc-200 bg-white/70 px-4 backdrop-blur sm:px-6">
          <h1 className="truncate text-sm font-medium text-zinc-800">
            {/* 没有选中会话时显示占位标题「新对话」；选中了但标题为空才用默认值 */}
            {activeConversation ? activeConversation.title || DEFAULT_TITLE : '未选择会话'}
          </h1>
          {streaming && (
            <span className="flex items-center gap-1.5 text-xs text-zinc-400">
              <span className="size-1.5 animate-pulse rounded-full bg-accent" aria-hidden="true" />
              正在生成…
            </span>
          )}
        </header>

        {chatError && (
          <div className="shrink-0 border-b border-red-100 bg-red-50 px-4 py-2 text-sm text-red-600 sm:px-6">
            {chatError}
          </div>
        )}

        <MessageList messages={messages} live={live} loading={messagesLoading} />

        {/* 只有真的在生成时才显示“停止”；建会话的短暂等待仍显示“发送” */}
        <Composer onSend={handleSend} onStop={stop} streaming={streaming} />
      </div>
    </div>
  )
}
