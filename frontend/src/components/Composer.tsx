import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'

import { MODEL_OPTIONS } from '../lib/models'
import type { ModelId } from '../lib/models'

/** 输入上限与后端的 8000 字保持一致，先在本地拦住超长输入。 */
const MAX_CONTENT_CHARS = 8000
/** textarea 自增高的上限，超过后内部滚动。 */
const MAX_TEXTAREA_HEIGHT = 200

interface ComposerProps {
  /** 发送一条消息；由页面决定会话 id。返回 false 表示没发出去（保留输入）。 */
  onSend: (input: {
    content: string
    model: ModelId
    thinking: boolean
    webSearch: boolean
  }) => Promise<boolean>
  /** 点“停止”。 */
  onStop: () => void
  /** 生成中：按钮变“停止”，模型与开关置灰（只影响下一轮）。 */
  streaming: boolean
}

/** 开关胶囊：一个图标位 + 文案，选中时用强调色描边。 */
function ToggleChip({
  label,
  active,
  disabled,
  onToggle,
}: {
  label: string
  active: boolean
  disabled: boolean
  onToggle: () => void
}) {
  return (
    <button
      aria-pressed={active}
      className={`rounded-full border px-3 py-1 text-xs transition disabled:cursor-not-allowed disabled:opacity-50 ${
        active
          ? 'border-accent/40 bg-accent-soft text-accent'
          : 'border-zinc-200 bg-white text-zinc-500 hover:border-zinc-300 hover:text-zinc-700'
      }`}
      type="button"
      disabled={disabled}
      onClick={onToggle}
    >
      {label}
    </button>
  )
}

/** 底部输入区：自增高 textarea + 模型下拉 + 两个开关 + 发送 / 停止。 */
export default function Composer({ onSend, onStop, streaming }: ComposerProps) {
  const [content, setContent] = useState('')
  const [model, setModel] = useState<ModelId>('deepseek-flash')
  const [thinking, setThinking] = useState(false)
  const [webSearch, setWebSearch] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  // 内容变化时按 scrollHeight 自增高；先归零再量，缩小时也能回落
  useEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) {
      return
    }
    textarea.style.height = 'auto'
    textarea.style.height = `${Math.min(textarea.scrollHeight, MAX_TEXTAREA_HEIGHT)}px`
  }, [content])

  const trimmed = content.trim()
  const canSend = trimmed.length > 0 && trimmed.length <= MAX_CONTENT_CHARS && !streaming

  async function submit() {
    if (!canSend) {
      return
    }
    // 先清空让界面立刻响应；后端拒绝（409/网络异常）时再把原文放回去
    const pending = content
    setContent('')
    const accepted = await onSend({ content: trimmed, model, thinking, webSearch })
    if (!accepted) {
      setContent(pending)
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // 输入法组字中的回车是在确认候选词，不能当作发送
    if (event.nativeEvent.isComposing) {
      return
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void submit()
    }
  }

  return (
    <div className="border-t border-zinc-200 bg-white/80 backdrop-blur">
      <div className="mx-auto w-full max-w-[760px] px-4 py-3 sm:px-6">
        {/* 窄屏时开关换行而不是被裁掉 */}
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="composer-model">
            模型
          </label>
          <select
            id="composer-model"
            className="max-w-[45vw] rounded-full border border-zinc-200 bg-white px-3 py-1 text-xs text-zinc-600 outline-none transition focus:border-accent disabled:cursor-not-allowed disabled:opacity-50"
            value={model}
            disabled={streaming}
            onChange={(event) => setModel(event.target.value as ModelId)}
          >
            {MODEL_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}（{option.hint}）
              </option>
            ))}
          </select>

          <ToggleChip
            label="深度思考"
            active={thinking}
            disabled={streaming}
            onToggle={() => setThinking((value) => !value)}
          />
          <ToggleChip
            label="联网搜索"
            active={webSearch}
            disabled={streaming}
            onToggle={() => setWebSearch((value) => !value)}
          />
        </div>

        <div className="flex items-end gap-2 rounded-2xl border border-zinc-200 bg-white px-3 py-2.5 shadow-[0_1px_2px_rgba(24,24,27,0.04)] transition focus-within:border-accent/40 sm:gap-3 sm:px-4 sm:py-3">
          <label className="sr-only" htmlFor="composer-content">
            消息内容
          </label>
          <textarea
            id="composer-content"
            ref={textareaRef}
            className="max-h-[200px] min-h-[24px] w-full min-w-0 flex-1 resize-none bg-transparent text-[15px] leading-6 text-zinc-900 outline-none placeholder:text-zinc-400"
            rows={1}
            value={content}
            placeholder="给 DeepSeek 发送消息…"
            onChange={(event) => setContent(event.target.value)}
            onKeyDown={handleKeyDown}
          />

          {streaming ? (
            <button
              className="shrink-0 rounded-xl bg-zinc-800 px-4 py-2 text-sm font-medium text-white transition hover:bg-zinc-700"
              type="button"
              onClick={onStop}
            >
              停止
            </button>
          ) : (
            <button
              className="shrink-0 rounded-xl bg-accent px-4 py-2 text-sm font-medium text-white transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-40"
              type="button"
              disabled={!canSend}
              onClick={() => void submit()}
            >
              发送
            </button>
          )}
        </div>

        <p className="mt-1.5 flex flex-wrap justify-between gap-2 text-[11px] text-zinc-400">
          <span className="hidden sm:inline">Enter 发送，Shift+Enter 换行</span>
          {trimmed.length > MAX_CONTENT_CHARS && (
            <span className="text-red-500">消息不能超过 {MAX_CONTENT_CHARS} 字</span>
          )}
        </p>
      </div>
    </div>
  )
}
