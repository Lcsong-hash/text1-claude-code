import { create } from 'zustand'

import { api } from '../api/client'

/** 会话栏里的一项；`updated_at` 在新建后可能缺失（后端未下发）。 */
export interface Conversation {
  id: number
  title: string
  updated_at?: string | null
  /** 仅为占位插入（来自 `?c=`，尚未经列表接口确认）；加载失败时可安全撤掉。 */
  provisional?: boolean
}

interface ConversationState {
  /** 会话列表，新建的排在最前。 */
  items: Conversation[]
  /** 首次拉取列表是否仍在进行。 */
  loading: boolean
  /** 拉取列表；失败时保留本地已有项，不弹错误（列表接口在 Task 9 才补全）。 */
  load: () => Promise<void>
  /** 新建会话并插入列表头部。 */
  create: () => Promise<Conversation>
  /** 用流结束帧里的 title 更新本地标题（首轮对话后端会自动起标题）。 */
  applyTitle: (id: number, title: string | null) => void
  /** 刷新后只带了 `?c=<id>`：把未知会话补进列表，避免会话栏空白。 */
  ensureKnown: (id: number, title: string) => void
  /** 撤掉占位条目：加载失败（会话不存在 / 不属于当前用户）时用。 */
  removeProvisional: (id: number) => void
}

export const useConversationStore = create<ConversationState>()((set, get) => ({
  items: [],
  loading: false,

  async load() {
    if (get().loading) {
      return
    }
    set({ loading: true })
    try {
      const items = await api<Conversation[]>('/api/conversations')
      set({ items: Array.isArray(items) ? items : [] })
    } catch {
      // 列表接口尚未实现（Task 9）或暂时不可用：保留本次会话已创建的条目
    } finally {
      set({ loading: false })
    }
  },

  async create() {
    const conversation = await api<Conversation>('/api/conversations', { method: 'POST' })
    set((state) => ({
      items: [conversation, ...state.items.filter((item) => item.id !== conversation.id)],
    }))
    return conversation
  },

  applyTitle(id, title) {
    if (!title) {
      return
    }
    set((state) => ({
      items: state.items.map((item) => (item.id === id ? { ...item, title } : item)),
    }))
  },

  ensureKnown(id, title) {
    if (get().items.some((item) => item.id === id)) {
      return
    }
    set((state) => ({ items: [{ id, title, provisional: true }, ...state.items] }))
  },

  removeProvisional(id) {
    // 只删占位项：列表接口确认过的会话不该因一次加载失败从会话栏消失
    set((state) => ({
      items: state.items.filter((item) => !(item.id === id && item.provisional)),
    }))
  },
}))
