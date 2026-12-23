import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import MessageList from '../components/MessageList'
import Chat from '../pages/Chat'
import { useAuthStore } from '../store/authStore'
import { useChatStore } from '../store/chatStore'
import type { ChatMessage } from '../store/chatStore'

/**
 * 记录当前路由的 search 串：MemoryRouter 只改内存里的 history，不碰
 * window.location，只能在组件树里读。用 useEffect 落地，避免渲染期副作用。
 */
let currentSearch = ''

function LocationProbe() {
  const { search } = useLocation()
  useEffect(() => {
    currentSearch = search
  }, [search])
  return null
}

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

  it('test_clearing_c_keeps_unrelated_query_params', async () => {
    // 坏链接上可能还带着别的参数（utm、调试标记…）：失败收尾只该摘掉 c
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string) => {
        if (path === '/api/conversations') {
          return json([])
        }
        return json({ detail: '会话不存在' }, 404)
      }),
    )

    render(
      <MemoryRouter initialEntries={['/?c=999&utm_source=demo']}>
        <LocationProbe />
        <Chat />
      </MemoryRouter>,
    )

    expect(await screen.findByText('会话不存在')).toBeTruthy()
    // location 是 effect 里落地的，再等一轮微任务
    await waitFor(() => expect(currentSearch).not.toContain('c=999'))
    // URL 回退到「未选中」，但 utm_source 必须保留
    const params = new URLSearchParams(currentSearch)
    expect(params.get('c')).toBeNull()
    expect(params.get('utm_source')).toBe('demo')
  })

  it('test_double_clicking_a_conversation_loads_it_once', async () => {
    // 加载还没回来时用户又点了一下：不能发两次请求，也不该出现两份历史
    let resolveMessages: (response: Response) => void = () => undefined
    let messageCalls = 0
    const fetchMock = vi.fn(async (path: string) => {
      if (path === '/api/conversations') {
        return json([{ id: 5, title: '旧会话' }])
      }
      messageCalls += 1
      return new Promise<Response>((resolve) => {
        resolveMessages = resolve
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(
      <MemoryRouter initialEntries={['/']}>
        <Chat />
      </MemoryRouter>,
    )

    const railButton = await screen.findByRole('button', { name: '旧会话' })
    railButton.click()
    // 等第一次请求真正发出去（界面进入“加载中”），再点第二次
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(messageCalls).toBe(1)
    railButton.click()
    await new Promise((resolve) => setTimeout(resolve, 50))

    // 加载尚未返回时再点一次：不能并发发出第二个请求
    expect(messageCalls).toBe(1)

    resolveMessages(
      json([
        { id: 1, role: 'user', content: '只加载一次', model: 'deepseek-flash', thinking: false, web_search: false },
      ]),
    )
    expect(await screen.findByText('只加载一次')).toBeTruthy()
    expect(screen.getAllByText('只加载一次')).toHaveLength(1)
  })

  it('test_404_id_is_not_retried_in_a_loop', async () => {
    // 404 属于永久性失败：加载失败后不能「effect 再跑 → 又 404」无限循环
    const fetchMock = vi.fn(async (path: string) => {
      if (path === '/api/conversations') {
        return json([])
      }
      return json({ detail: '会话不存在' }, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(
      <MemoryRouter initialEntries={['/?c=999']}>
        <Chat />
      </MemoryRouter>,
    )

    expect(await screen.findByText('会话不存在')).toBeTruthy()
    const historyCalls = () =>
      fetchMock.mock.calls.filter(([path]) => String(path).endsWith('/messages')).length
    const afterFirst = historyCalls()
    expect(afterFirst).toBe(1)

    // 再等若干轮事件循环：同一个坏 id 不应被自动重试
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(historyCalls()).toBe(1)
  })

  it('test_network_failure_can_be_retried_by_clicking_the_rail', async () => {
    // 第一次是网络故障（fetch 直接 reject），后端恢复后点会话栏应能打开
    let backendDown = true
    const fetchMock = vi.fn(async (path: string) => {
      if (path === '/api/conversations') {
        return json([{ id: 5, title: '旧会话' }])
      }
      if (backendDown) {
        throw new TypeError('Failed to fetch')
      }
      return json([
        { id: 1, role: 'user', content: '恢复后的历史', model: 'deepseek-flash', thinking: false, web_search: false },
      ])
    })
    vi.stubGlobal('fetch', fetchMock)

    render(
      <MemoryRouter initialEntries={['/?c=5']}>
        <LocationProbe />
        <Chat />
      </MemoryRouter>,
    )

    // 失败：报中文错误；暂时性故障保留 ?c=，刷新即可重试
    expect(await screen.findByText('网络异常，请稍后重试')).toBeTruthy()
    expect(new URLSearchParams(currentSearch).get('c')).toBe('5')
    // 消息区是空的，不会把上一条会话的内容留在界面上
    expect(screen.queryByText('恢复后的历史')).toBeNull()

    // 后端恢复，用户点会话栏里的那条会话
    backendDown = false
    screen.getByRole('button', { name: '旧会话' }).click()

    expect(await screen.findByText('恢复后的历史')).toBeTruthy()
    expect(screen.queryByText('网络异常，请稍后重试')).toBeNull()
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
        <LocationProbe />
        <Chat />
      </MemoryRouter>,
    )

    // `?c=5` 让页面直接落在该会话上：顶栏与会话栏各显示一次标题
    expect((await screen.findAllByText('旧会话')).length).toBeGreaterThanOrEqual(2)
  })
})
