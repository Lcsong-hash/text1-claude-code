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
