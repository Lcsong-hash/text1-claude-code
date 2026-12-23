import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useAuthStore } from '../../store/authStore'
import { api, ApiError, resetUnauthorizedHandler, setUnauthorizedHandler } from '../client'

/** 构造一个 fetch 响应，便于逐个用例替换远程返回。 */
function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** 让所有请求都拿到同一个 401。 */
function stub401(detail = '未登录') {
  const fetchMock = vi.fn(async () => jsonResponse({ detail }, 401))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('api 请求封装', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    // 默认处理器即 window.location.assign；需要断言的用例再自行注入 spy
    resetUnauthorizedHandler()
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
    stub401()

    await expect(api('/api/conversations')).rejects.toBeInstanceOf(ApiError)

    // 会话失效：本地用户被清空，并跳转到登录页
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(useAuthStore.getState().user).toBeNull()
  })

  it('test_load_me_401_clears_user_without_redirect', async () => {
    // 初始化时探测登录态必然拿到 401：必须清空 user（否则界面停留在登录壳里），但不能跳转
    const navigate = vi.fn()
    setUnauthorizedHandler(navigate)
    useAuthStore.setState({ user: { id: 1, username: 'alice' }, loading: false })
    stub401()

    await useAuthStore.getState().loadMe()

    expect(navigate).not.toHaveBeenCalled()
    expect(useAuthStore.getState().user).toBeNull()
    expect(useAuthStore.getState().loading).toBe(false)
  })

  it('test_me_call_without_opt_still_redirects', async () => {
    // 豁免只属于「初始化探测」这一次调用，不能按路径永久豁免
    const navigate = vi.fn()
    setUnauthorizedHandler(navigate)
    stub401()

    await expect(api('/api/auth/me')).rejects.toBeInstanceOf(ApiError)

    expect(navigate).toHaveBeenCalledTimes(1)
  })

  it('test_login_401_does_not_redirect_but_clears_user', async () => {
    // 密码错误本身是 401：不能跳转（会抹掉页面红字），但本地残留的用户必须清掉
    const navigate = vi.fn()
    setUnauthorizedHandler(navigate)
    useAuthStore.setState({ user: { id: 1, username: 'alice' }, loading: false })
    stub401('用户名或密码错误')

    await expect(useAuthStore.getState().login('alice', 'wrongpass')).rejects.toMatchObject({
      status: 401,
      detail: '用户名或密码错误',
    })

    expect(navigate).not.toHaveBeenCalled()
    expect(useAuthStore.getState().user).toBeNull()
  })

  it('test_logout_401_clears_user_and_redirects', async () => {
    // 退出接口自身 401（Cookie 已过期）同样属于会话失效：清空并跳登录页
    const navigate = vi.fn()
    setUnauthorizedHandler(navigate)
    useAuthStore.setState({ user: { id: 1, username: 'alice' }, loading: false })
    stub401()

    await useAuthStore.getState().logout()

    expect(navigate).toHaveBeenCalledTimes(1)
    expect(useAuthStore.getState().user).toBeNull()
  })

  it('test_api_default_handler_redirects_via_location_assign', async () => {
    // 没有接入路由时（或 App 卸载后）退化为整页跳转
    const assign = vi.fn()
    const original = Object.getOwnPropertyDescriptor(window, 'location')
    Object.defineProperty(window, 'location', { configurable: true, value: { assign } })
    try {
      resetUnauthorizedHandler()
      stub401()

      await expect(api('/api/conversations')).rejects.toBeInstanceOf(ApiError)

      expect(assign).toHaveBeenCalledTimes(1)
      expect(assign).toHaveBeenCalledWith('/login')
    } finally {
      if (original) {
        Object.defineProperty(window, 'location', original)
      }
    }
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
