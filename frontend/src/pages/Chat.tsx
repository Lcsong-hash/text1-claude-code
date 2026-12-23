import { useNavigate } from 'react-router-dom'

import { useAuthStore } from '../store/authStore'

/**
 * 聊天主页占位。
 * 真正的会话栏、消息流与输入框由后续任务实现，这里只保留登录后的落点与登出入口。
 */
export default function Chat() {
  const navigate = useNavigate()
  const user = useAuthStore((state) => state.user)
  const logout = useAuthStore((state) => state.logout)

  async function handleLogout() {
    await logout()
    navigate('/login', { replace: true })
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex items-center justify-between border-b border-zinc-200 bg-white/70 px-6 py-3 backdrop-blur">
        <div className="flex items-center gap-2.5">
          <span className="flex size-8 items-center justify-center rounded-lg bg-accent text-sm font-semibold text-white">
            深
          </span>
          <span className="text-sm font-medium text-zinc-800">DeepSeek 对话</span>
        </div>

        <div className="flex items-center gap-3 text-sm text-zinc-500">
          <span>{user?.username}</span>
          <button
            className="rounded-md px-3 py-1.5 text-zinc-600 transition hover:bg-zinc-100 hover:text-zinc-900"
            type="button"
            onClick={handleLogout}
          >
            退出登录
          </button>
        </div>
      </header>

      <main className="flex flex-1 items-center justify-center px-6">
        <div className="text-center">
          <h1 className="text-lg font-medium text-zinc-800">
            你好，{user?.username}
          </h1>
          <p className="mt-2 text-sm text-zinc-400">聊天界面正在建设中，敬请期待。</p>
        </div>
      </main>
    </div>
  )
}
