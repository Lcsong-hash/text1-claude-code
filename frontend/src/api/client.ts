import { useAuthStore } from '../store/authStore'

/** 统一的 HTTP 错误：保留后端状态码与中文 detail，页面可直接展示 message。 */
export class ApiError extends Error {
  /** HTTP 状态码，例如 400 / 401 / 422。 */
  readonly status: number
  /** 后端返回的中文 detail；非字符串或缺失时使用兜底文案。 */
  readonly detail: string

  constructor(status: number, detail: string) {
    super(detail)
    this.name = 'ApiError'
    this.status = status
    this.detail = detail
  }
}

/** 会话失效时的处理方式：清理本地状态后跳转登录页。 */
type UnauthorizedHandler = () => void

// 未接入路由时退化为整页跳转；App 挂载后会用路由跳转覆盖它
let unauthorizedHandler: UnauthorizedHandler | null = () => {
  window.location.assign('/login')
}

/**
 * 注入 401 处理函数（通常由 App 传入路由的 navigate）。
 * 传 null 表示关闭自动跳转。
 */
export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler
}

/** 这两个接口的 401 属于业务结果，不是会话过期，不能触发跳转。 */
function isCredentialProbe(path: string): boolean {
  // /api/auth/me：首次加载时必然可能 401，若跳转会造成 /login ↔ / 死循环
  // /api/auth/login：密码错误本身返回 401，跳转会清掉页面上的错误提示
  return path.startsWith('/api/auth/me') || path.startsWith('/api/auth/login')
}

/** 读取响应体：204 或空体返回 null，非 JSON 也不抛异常。 */
async function readBody(response: Response): Promise<unknown> {
  if (response.status === 204) {
    return null
  }
  const text = await response.text()
  if (!text) {
    return null
  }
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

/** 从响应体中取出中文 detail；pydantic 的 422 是数组，此时返回 null。 */
function extractDetail(body: unknown): string | null {
  if (typeof body !== 'object' || body === null || !('detail' in body)) {
    return null
  }
  const { detail } = body as { detail?: unknown }
  return typeof detail === 'string' && detail.length > 0 ? detail : null
}

/** 后端没给可读 detail 时的兜底中文提示。 */
function fallbackMessage(status: number): string {
  if (status === 401) {
    return '未登录'
  }
  if (status === 422) {
    return '请求参数有误，请检查后重试'
  }
  return `请求失败（${status}）`
}

/**
 * 请求后端接口。
 * Cookie 为 httpOnly，前端读不到，必须靠 credentials: "include" 让浏览器自动携带；
 * 非 2xx 时抛出 ApiError，401 还会清空本地用户并跳转登录页。
 */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body != null && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }

  const response = await fetch(path, {
    ...init,
    headers,
    credentials: 'include',
  })
  const body = await readBody(response)

  if (!response.ok) {
    const detail = extractDetail(body) ?? fallbackMessage(response.status)
    if (response.status === 401 && !isCredentialProbe(path)) {
      useAuthStore.setState({ user: null })
      unauthorizedHandler?.()
    }
    throw new ApiError(response.status, detail)
  }

  return body as T
}
