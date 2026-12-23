/** 全局加载占位：在登录态尚未确定时避免闪现登录页或空白。 */
export default function PageLoading() {
  return (
    <div className="flex min-h-dvh items-center justify-center">
      <div className="flex flex-col items-center gap-3 text-sm text-zinc-400">
        <span
          className="size-5 animate-spin rounded-full border-2 border-zinc-200 border-t-accent"
          aria-hidden="true"
        />
        正在加载…
      </div>
    </div>
  )
}
