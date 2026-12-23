import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import MessageList from '../components/MessageList'
import Chat from '../pages/Chat'
import { useAuthStore } from '../store/authStore'
import { useChatStore } from '../store/chatStore'
import type { ChatMessage } from '../store/chatStore'

/** 构造一个 JSON 响应。 */
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** 构造一条完整的页面消息，只覆盖用例关心的字段。 */
function message(patch: Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role' | 'content'>): ChatMessage {
  return {
    reasoning: null,
    sources: [],
    usage: null,
    finishReason: null,
    model: 'deepseek-flash',
    thinking: false,
    webSearch: false,
    ...patch,
  }
}

describe('对话页渲染冒烟', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    useChatStore.setState({
      conversationId: null,
      messages: [],
      streaming: false,
      loading: false,
      error: null,
      live: null,
    })
    useAuthStore.setState({ user: { id: 1, username: 'alice' }, loading: false })
  })

  // 未开启 globals，@testing-library 的自动清理不会触发，这里显式卸载
  afterEach(() => {
    cleanup()
  })

  it('test_message_list_renders_thinking_markdown_and_sources', () => {
    render(
      <MessageList
        messages={[
          message({ id: 1, role: 'user', content: '写个快排' }),
          message({
            id: 2,
            role: 'assistant',
            content: '```python\ndef q(a):\n    return a\n```\n\n结束',
            reasoning: '先想一想',
            sources: [{ title: '站点', url: 'https://example.com' }],
            thinking: true,
            webSearch: true,
            finishReason: 'stop',
          }),
        ]}
        live={null}
      />,
    )

    expect(screen.getByText('写个快排')).toBeTruthy()
    // 思考块（本任务的灰字占位）在正文之前
    expect(screen.getByText('深度思考')).toBeTruthy()
    // 代码块的语言标签与复制按钮
    expect(screen.getByText('python')).toBeTruthy()
    expect(screen.getByText('复制')).toBeTruthy()
    // 来源占位
    expect(screen.getByText('来源 1 条')).toBeTruthy()
  })

  it('test_opening_unknown_conversation_leaves_no_phantom_entry', async () => {
    // `?c=999` 是别人的或不存在的会话：历史接口 404。
    // 列表接口此时也未实现（Task 9 才补），因此没有任何后续刷新能替我们
    // 掩盖幽灵条目——这正是用户刷新一个坏链接时看到的真实状态。
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ detail: '会话不存在' }, 404)),
    )

    render(
      <MemoryRouter initialEntries={['/?c=999']}>
        <Chat />
      </MemoryRouter>,
    )

    // 明确的错误提示
    expect(await screen.findByText('会话不存在')).toBeTruthy()
    // 会话栏没有为 999 补出来的幽灵项
    expect(screen.queryByRole('button', { name: '新对话' })).toBeNull()
    // 顶栏也不该声称当前在某个会话里
    expect(screen.queryByRole('heading', { name: '新对话' })).toBeNull()
    expect(screen.getByRole('heading', { name: '未选择会话' })).toBeTruthy()
  })

  it('test_opening_unknown_conversation_that_loads_adds_it_to_rail', async () => {
    // 刷新前刚建好的会话可能还不在列表里：加载成功后要补进会话栏
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string) => {
        if (path === '/api/conversations') {
          return json([])
        }
        if (path.endsWith('/messages')) {
          return json([
            { id: 1, role: 'user', content: '历史提问', model: 'deepseek-flash', thinking: false, web_search: false },
          ])
        }
        return json({ detail: '未找到' }, 404)
      }),
    )

    render(
      <MemoryRouter initialEntries={['/?c=7']}>
        <Chat />
      </MemoryRouter>,
    )

    expect(await screen.findByText('历史提问')).toBeTruthy()
    // 补进会话栏的是占位标题，并且顶栏当前就在这个会话上
    expect(screen.getAllByText('新对话').length).toBeGreaterThan(0)
  })

  it('test_chat_page_loads_conversations_and_restores_active_from_url', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string) => {
        if (path === '/api/conversations') {
          return json([{ id: 5, title: '旧会话' }])
        }
        return json([])
      }),
    )

    render(
      <MemoryRouter initialEntries={['/?c=5']}>
        <Chat />
      </MemoryRouter>,
    )

    // `?c=5` 让页面直接落在该会话上：顶栏与会话栏各显示一次标题
    expect((await screen.findAllByText('旧会话')).length).toBeGreaterThanOrEqual(2)
  })
})
