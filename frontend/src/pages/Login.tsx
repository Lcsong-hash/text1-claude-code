import { useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'

import { ApiError } from '../api/client'
import AuthCard from '../components/AuthCard'
import { validateLoginInput } from '../lib/credentials'
import { useAuthStore } from '../store/authStore'

/** 登录页：居中卡片，用户名 + 密码。 */
export default function Login() {
  const navigate = useNavigate()
  const login = useAuthStore((state) => state.login)

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) {
      return
    }

    const localError = validateLoginInput(username, password)
    if (localError) {
      setError(localError)
      return
    }

    setError(null)
    setSubmitting(true)
    try {
      await login(username.trim(), password)
      navigate('/', { replace: true })
    } catch (err) {
      // 后端 401 的文案是「用户名或密码错误」，直接展示，不区分是哪个字段出错
      setError(err instanceof ApiError ? err.detail : '网络异常，请稍后重试')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <AuthCard
      title="登录"
      subtitle="登录后即可开始对话"
      footer={
        <>
          还没有账号？
          <Link className="ml-1 font-medium text-accent hover:underline" to="/register">
            立即注册
          </Link>
        </>
      }
    >
      <form className="space-y-4" onSubmit={handleSubmit} noValidate>
        <div className="space-y-1.5">
          <label className="block text-sm font-medium text-zinc-700" htmlFor="login-username">
            用户名
          </label>
          <input
            id="login-username"
            className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none transition placeholder:text-zinc-400 focus:border-accent focus:ring-2 focus:ring-accent/20"
            autoComplete="username"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            placeholder="请输入用户名"
          />
        </div>

        <div className="space-y-1.5">
          <label className="block text-sm font-medium text-zinc-700" htmlFor="login-password">
            密码
          </label>
          <input
            id="login-password"
            className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none transition placeholder:text-zinc-400 focus:border-accent focus:ring-2 focus:ring-accent/20"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="请输入密码"
          />
        </div>

        {error && (
          <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600" role="alert">
            {error}
          </p>
        )}

        <button
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-medium text-white transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
          type="submit"
          disabled={submitting}
        >
          {submitting && (
            <span
              className="size-4 animate-spin rounded-full border-2 border-white/40 border-t-white"
              aria-hidden="true"
            />
          )}
          {submitting ? '登录中…' : '登录'}
        </button>
      </form>
    </AuthCard>
  )
}
