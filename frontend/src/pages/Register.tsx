import { useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'

import { ApiError } from '../api/client'
import AuthCard from '../components/AuthCard'
import { validatePassword, validateUsername } from '../lib/credentials'
import { useAuthStore } from '../store/authStore'

/** 注册页：与登录页同款卡片，多出密码格式提示。 */
export default function Register() {
  const navigate = useNavigate()
  const register = useAuthStore((state) => state.register)

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) {
      return
    }

    const localError = validateUsername(username.trim()) ?? validatePassword(password)
    if (localError) {
      setError(localError)
      return
    }

    setError(null)
    setSubmitting(true)
    try {
      // 注册成功即自动登录（后端会下发会话 Cookie）
      await register(username.trim(), password)
      navigate('/', { replace: true })
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : '网络异常，请稍后重试')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <AuthCard
      title="注册"
      subtitle="创建账号，开始与 DeepSeek 对话"
      footer={
        <>
          已有账号？
          <Link className="ml-1 font-medium text-accent hover:underline" to="/login">
            直接登录
          </Link>
        </>
      }
    >
      <form className="space-y-4" onSubmit={handleSubmit} noValidate>
        <div className="space-y-1.5">
          <label className="block text-sm font-medium text-zinc-700" htmlFor="register-username">
            用户名
          </label>
          <input
            id="register-username"
            className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none transition placeholder:text-zinc-400 focus:border-accent focus:ring-2 focus:ring-accent/20"
            autoComplete="username"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            placeholder="3–32 位字母、数字或下划线"
          />
        </div>

        <div className="space-y-1.5">
          <label className="block text-sm font-medium text-zinc-700" htmlFor="register-password">
            密码
          </label>
          <input
            id="register-password"
            className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none transition placeholder:text-zinc-400 focus:border-accent focus:ring-2 focus:ring-accent/20"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="至少 6 位"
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
          {submitting ? '注册中…' : '注册并登录'}
        </button>
      </form>
    </AuthCard>
  )
}
