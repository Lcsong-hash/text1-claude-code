interface ThinkingBlockProps {
  /** 思考原文。 */
  content: string
  /** 是否仍在生成：生成中自动展开，结束后收起。 */
  streaming?: boolean
}

/**
 * 思考块占位实现：本任务只渲染普通灰字块。
 * 折叠交互、字数统计与"已深度思考"标题由 Task 7 完整化。
 */
export default function ThinkingBlock({ content }: ThinkingBlockProps) {
  if (!content.trim()) {
    return null
  }

  return (
    <section className="mb-3 rounded-xl border border-zinc-200 bg-zinc-50/80 px-4 py-3">
      <p className="mb-1.5 text-xs font-medium text-zinc-400">深度思考</p>
      <div className="whitespace-pre-wrap font-mono text-xs leading-6 text-zinc-500">
        {content}
      </div>
    </section>
  )
}
