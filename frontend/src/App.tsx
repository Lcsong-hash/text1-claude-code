import { useEffect, useRef } from 'react'
import { Navigate, Route, Routes, useNavigate } from 'react-router-dom'

import { setUnauthorizedHandler } from './api/client'
import PageLoading from './components/PageLoading'
import Chat from './pages/Chat'
import Login from './pages/Login'
import Register from './pages/Register'
import { useAuthStore } from './store/authStore'

export default function App() {
  const navigate = useNavigate()
  const user = useAuthStore((state) => state.user)
  const loading = useAuthStore((state) => state.loading)
  const loadMe = useAuthStore((state) => state.loadMe)
  // StrictMode 下 effect 会执行两次，用 ref 保证只探测一次登录态
  const loaded = useRef(false)

  // 任意接口返回 401 时由 client 调用：清空用户后走路由跳转，避免整页刷新
  useEffect(() => {
    setUnauthorizedHandler(() => navigate('/login', { replace: true }))
    return () => setUnauthorizedHandler(null)
  }, [navigate])

  useEffect(() => {
    if (loaded.current) {
      return
    }
    loaded.current = true
    void loadMe()
  }, [loadMe])

  // 登录态未确定时先显示占位，避免已登录用户刷新时闪一下登录页
  if (loading) {
    return <PageLoading />
  }

  return (
    <Routes>
      {/* 已登录访问登录 / 注册页时直接回主页 */}
      <Route path="/login" element={user ? <Navigate to="/" replace /> : <Login />} />
      <Route path="/register" element={user ? <Navigate to="/" replace /> : <Register />} />
      <Route path="/" element={user ? <Chat /> : <Navigate to="/login" replace />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
