import { create } from 'zustand'

import { api } from '../api/client'

/** 当前登录用户，仅包含后端公开的字段。 */
export interface AuthUser {
  id: number
  username: string
}

interface AuthState {
  /** 已登录用户；null 表示未登录。 */
  user: AuthUser | null
  /** 首次探测登录态是否仍在进行，用于避免刷新时闪一下登录页。 */
  loading: boolean
  login: (username: string, password: string) => Promise<void>
  register: (username: string, password: string) => Promise<void>
  logout: () => Promise<void>
  /** 刷新页面后用 Cookie 换回当前用户。 */
  loadMe: () => Promise<void>
}

export const useAuthStore = create<AuthState>()((set) => ({
  user: null,
  // 应用启动即视为“登录态未知”，loadMe 结束后才落定
  loading: true,

  async login(username, password) {
    // 密码错误本身返回 401：不跳转，否则页面上的错误提示会被清掉
    const user = await api<AuthUser>(
      '/api/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      },
      { noAuthRedirect: true },
    )
    set({ user, loading: false })
  },

  async register(username, password) {
    const user = await api<AuthUser>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    })
    set({ user, loading: false })
  },

  async logout() {
    try {
      await api<void>('/api/auth/logout', { method: 'POST' })
    } catch {
      // 网络异常时也要让本地立即登出，否则界面会卡在已登录状态
    } finally {
      set({ user: null })
    }
  },

  async loadMe() {
    set({ loading: true })
    try {
      // 首屏探测登录态拿到 401 是正常结果，不能跳转，否则 / ↔ /login 会来回重定向
      const user = await api<AuthUser>('/api/auth/me', {}, { noAuthRedirect: true })
      set({ user })
    } catch {
      // 401 表示 Cookie 不存在或已过期，属正常情况；其它错误同样按未登录处理
      set({ user: null })
    } finally {
      set({ loading: false })
    }
  },
}))
