import type { ReactNode } from 'react'

interface AuthCardProps {
  title: string
  subtitle: string
  children: ReactNode
  footer: ReactNode
}

/** 登录 / 注册共用的居中卡片外壳。 */
export default function AuthCard({ title, subtitle, children, footer }: AuthCardProps) {
  return (
    <main className="relative flex min-h-dvh items-center justify-center px-4 py-12">
      {/* 顶部一层极淡的强调色光晕，让纯白卡片不至于发飘 */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-64 bg-[radial-gradient(60%_100%_at_50%_0%,var(--color-accent-soft),transparent)]"
      />

      <section className="relative w-full max-w-sm rounded-2xl border border-zinc-200/80 bg-white/90 p-8 shadow-[0_18px_50px_-24px_rgba(24,24,27,0.25)] backdrop-blur">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-5 flex size-11 items-center justify-center rounded-xl bg-accent text-lg font-semibold text-white shadow-sm">
            深
          </div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-900">{title}</h1>
          <p className="mt-2 text-sm text-zinc-500">{subtitle}</p>
        </div>

        {children}

        <div className="mt-6 text-center text-sm text-zinc-500">{footer}</div>
      </section>
    </main>
  )
}
