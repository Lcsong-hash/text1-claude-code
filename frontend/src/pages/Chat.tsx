import { useCallback, useEffect, useRef, useState } from 'react'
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
  /**
   * 上一次自动加载失败的会话 id 与原因。
   * 只用来挡住「同一份 URL 反复失败 → 自动重试」的死循环；用户主动点会话
   * （selectConversation）会清掉它并触发一次重试。两种失败的处理差异在
   * loadConversation 里：404 摘掉 `?c=`（永久打不开），网络/5xx 保留 `?c=`
   * （刷新或再点一次即可重试）。
   */
  const failureRef = useRef<{ id: number; kind: 'not_found' | 'error' } | null>(null)
  /** 用户每次主动点会话都 +1：强制 effect 重跑一次，绕过上面的失败记忆。 */
  const [retryTick, setRetryTick] = useState(0)

  /** 只摘掉 `c`，保留其它查询参数。 */
  const clearSelectedParam = useCallback(() => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        next.delete('c')
        return next
      },
      { replace: true },
    )
  }, [setSearchParams])

  // 首屏拉会话列表；列表接口尚未实现时静默失败，不影响本次新建的会话
  useEffect(() => {
    void loadConversations()
  }, [loadConversations])

  /** 加载一个会话：成功补进会话栏，失败按原因收尾。 */
  const loadConversation = useCallback(
    async (conversationId: number) => {
      const result = await openConversation(conversationId)
      if (result === 'ok') {
        failureRef.current = null
        // 只有加载成功才把未知会话补进列表：`?c=` 完全可能是不存在或别人的
        // id，先插条目会让会话栏与顶栏留下一条永远打不开的“新对话”幽灵项
        ensureKnown(conversationId, DEFAULT_TITLE)
        return
      }
      if (result === 'stale') {
        // 加载期间用户已经切走：当前会话的状态与新选择无关，不要动
        return
      }
      failureRef.current = { id: conversationId, kind: result }
      // 撤掉占位条目并把界面退回「未选中」：错误条会说明原因，
      // 也避免发送一直打到加载失败的会话上
      removeProvisional(conversationId)
      resetChat()
      if (result === 'not_found') {
        // 404 是永久性的：把 c 从 URL 摘掉，刷新也不会再打这个 id
        clearSelectedParam()
      }
      // 网络/5xx 保留 ?c=：刷新页面（或点会话）就能重试，不用重新找会话
    },
    [openConversation, ensureKnown, removeProvisional, resetChat, clearSelectedParam],
  )

  // URL 是选中状态的唯一来源：`?c=` 变化就切会话
  useEffect(() => {
    if (queryId === null || queryId === activeId) {
      return
    }
    // 同一个 id 刚失败过就不再自动重试（否则「失败 → effect 再跑」会变成
    // 无限请求）。用户主动点会话会清掉失败记忆并让 retryTick +1，强制重试一次。
    if (failureRef.current?.id === queryId) {
      return
    }
    // 加载中的去重由上面的 `queryId === activeId` 兜住：openConversation 一进门
    // 就把 activeId 设成本会话，effect 随后的重跑会直接返回。
    void loadConversation(queryId)
  }, [queryId, activeId, loadConversation, retryTick])

  const activeConversation = conversations.find((item) => item.id === (queryId ?? activeId))

  async function handleLogout() {
    await logout()
    navigate('/login', { replace: true })
  }

  /** 选中会话：写 URL，由上面的 effect 负责加载消息。用户主动选择即视为一次重试。 */
  function selectConversation(id: number) {
    // 点会话是用户的显式意图：清掉失败记忆，让网络错误之后能重新加载
    failureRef.current = null
    // URL 里已经指向这个会话（加载失败后 activeId 可能被清空）：URL 不会变，
    // 只能靠 retryTick 让 effect 重跑
    if (queryId === id) {
      setRetryTick((tick) => tick + 1)
      return
    }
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
        // 新建的会话必然打得开，清掉上一条的失败记忆，避免它挡住后续加载
        failureRef.current = null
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
