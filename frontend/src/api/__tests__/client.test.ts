import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useAuthStore } from '../../store/authStore'
import { api, ApiError, setUnauthorizedHandler } from '../client'

/** 构造一个 fetch 响应，便于逐个用例替换远程返回。 */
function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('api 请求封装', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    setUnauthorizedHandler(null)
    useAuthStore.setState({ user: null, loading: false })
  })

  it('test_api_sends_json_and_parses_response', async () => {
    const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(
      async () => jsonResponse({ id: 1, username: 'alice' }, 200),
    )
    vi.stubGlobal('fetch', fetchMock)

    const user = await api<{ id: number; username: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'alice', password: 'secret123' }),
    })

    expect(user).toEqual({ id: 1, username: 'alice' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [path, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(path).toBe('/api/auth/login')
    expect(init.method).toBe('POST')
    // Cookie 是 httpOnly，只能靠 credentials: include 让浏览器自动携带
    expect(init.credentials).toBe('include')
    expect(new Headers(init.headers).get('Content-Type')).toContain('application/json')
    expect(init.body).toBe('{"username":"alice","password":"secret123"}')
  })

  it('test_api_on_401_redirects_to_login', async () => {
    const navigate = vi.fn()
    setUnauthorizedHandler(navigate)
    useAuthStore.setState({ user: { id: 1, username: 'alice' }, loading: false })
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ detail: '未登录' }, 401)))

    await expect(api('/api/conversations')).rejects.toBeInstanceOf(ApiError)

    // 会话失效：本地用户被清空，并跳转到登录页
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(useAuthStore.getState().user).toBeNull()
  })

  it('test_api_401_on_me_does_not_redirect', async () => {
    // 初始化时探测登录态必然拿到 401，此时不能再跳转，否则 /login 会被反复重定向
    const navigate = vi.fn()
    setUnauthorizedHandler(navigate)
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ detail: '未登录' }, 401)))

    await expect(api('/api/auth/me')).rejects.toBeInstanceOf(ApiError)

    expect(navigate).not.toHaveBeenCalled()
  })

  it('test_api_propagates_detail_message_on_400', async () => {
    const navigate = vi.fn()
    setUnauthorizedHandler(navigate)
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ detail: '用户名已存在' }, 400)))

    const error: unknown = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'alice', password: 'secret123' }),
    }).catch((err: unknown) => err)

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(400)
    // 页面直接展示后端的中文 detail，不做二次翻译
    expect((error as Error).message).toBe('用户名已存在')
    expect(navigate).not.toHaveBeenCalled()
  })
})
