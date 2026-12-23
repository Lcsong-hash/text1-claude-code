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

/** 默认处理器：尚未接入路由时退化为整页跳转。 */
function locationRedirect(): void {
  window.location.assign('/login')
}

let unauthorizedHandler: UnauthorizedHandler | null = locationRedirect

/** 注入 401 处理函数（App 会传入路由的 navigate）。传 null 表示不跳转。 */
export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler
}

/** 恢复默认的整页跳转处理器。 */
export function resetUnauthorizedHandler(): void {
  unauthorizedHandler = locationRedirect
}

/** 单次请求的可选项。 */
export interface ApiOptions {
  /**
   * 为 true 时，本次请求的 401 不触发跳转。
   * 只用于「探测登录态」这类预期内的 401（loadMe / 登录失败），
   * 且必须逐次显式传入，避免按路径永久豁免而漏掉真正的会话过期。
   */
  noAuthRedirect?: boolean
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
 * Cookie 为 httpOnly，前端读不到，必须靠 credentials: "include" 让浏览器自动携带。
 * 非 2xx 抛 ApiError；任何 401 都会清空本地用户，除非显式传入 noAuthRedirect 才不跳转。
 */
export async function api<T>(
  path: string,
  init: RequestInit = {},
  options: ApiOptions = {},
): Promise<T> {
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
    if (response.status === 401) {
      // 不论是否跳转都先清空：否则 Cookie 过期后界面会停在“已登录”的空壳里
      useAuthStore.setState({ user: null })
      if (!options.noAuthRedirect) {
        unauthorizedHandler?.()
      }
    }
    throw new ApiError(response.status, extractDetail(body) ?? fallbackMessage(response.status))
  }

  return body as T
}
