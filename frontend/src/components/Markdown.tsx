import { useState } from 'react'
import type { ReactNode } from 'react'
import Markdown from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'

/**
 * hast 节点在本文件里只用到 tagName / properties / children / value。
 * 本地声明最小结构，避免直接依赖 react-markdown 的间接类型包。
 */
interface HastNode {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

/** 递归取出 hast 节点里的纯文本：高亮后代码被拆成多层 span，不能只读第一层。 */
function textOf(node: HastNode | undefined): string {
  if (!node) {
    return ''
  }
  if (node.type === 'text') {
    return node.value ?? ''
  }
  return (node.children ?? []).map(textOf).join('')
}

/** 从 `<pre>` 的 hast 节点里取出代码文本与语言；不是代码块时返回 null。 */
function readCodeBlock(node: HastNode | undefined): { lang: string | null; code: string } | null {
  const codeElement = node?.children?.find(
    (child) => child.type === 'element' && child.tagName === 'code',
  )
  if (!codeElement) {
    return null
  }
  const rawClass = codeElement.properties?.className
  const classNames = Array.isArray(rawClass) ? rawClass.map(String) : []
  const languageClass = classNames.find((name) => name.startsWith('language-'))
  const lang = languageClass ? languageClass.slice('language-'.length) : null
  // 末尾换行是 Markdown 语法的产物，复制时去掉
  const code = textOf(codeElement).replace(/\n$/, '')
  return { lang, code }
}

interface CodeBlockProps {
  node: HastNode | undefined
  streaming: boolean
  children: ReactNode
}

/** 代码块：外层容器 + 语言标签 + 复制按钮；高亮 class 由 rehype-highlight 注入。 */
function CodeBlock({ node, streaming, children }: CodeBlockProps) {
  const [copied, setCopied] = useState(false)
  const block = readCodeBlock(node)

  async function handleCopy() {
    if (!block) {
      return
    }
    try {
      await navigator.clipboard.writeText(block.code)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // 剪贴板不可用（非安全上下文）时静默失败，不打断阅读
    }
  }

  return (
    <div className="my-4 overflow-hidden rounded-xl border border-zinc-200 bg-zinc-50">
      <div className="flex items-center justify-between border-b border-zinc-200 px-3 py-1.5">
        <span className="font-mono text-xs text-zinc-400">{block?.lang ?? '代码'}</span>
        {!streaming && block && (
          <button
            className="rounded-md px-2 py-1 text-xs text-zinc-500 transition hover:bg-zinc-200/70 hover:text-zinc-800"
            type="button"
            onClick={handleCopy}
          >
            {copied ? '已复制' : '复制'}
          </button>
        )}
      </div>
      <pre className="overflow-x-auto px-4 py-3 text-[13px] leading-relaxed">{children}</pre>
    </div>
  )
}

interface MarkdownViewProps {
  /** Markdown 原文；流式时可能以未闭合的代码围栏结尾，react-markdown 会按普通代码块渲染。 */
  children: string
  /** 正在生成：关闭复制按钮等依赖完整内容的交互。 */
  isStreaming?: boolean
}

/**
 * Markdown 渲染：react-markdown + remark-gfm + rehype-highlight。
 * 刻意不启用 rehype-raw：原文里的 HTML 一律转义，避免 XSS。
 */
export default function MarkdownView({ children, isStreaming = false }: MarkdownViewProps) {
  return (
    <div className="markdown-body text-[15px] leading-7 text-zinc-800">
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeHighlight]}
        components={{
          pre(props) {
            return (
              <CodeBlock node={props.node as HastNode | undefined} streaming={isStreaming}>
                {props.children}
              </CodeBlock>
            )
          },
          a({ node: _node, ...rest }) {
            // 必须把 react-markdown 的 node（hast 内部结构）摘掉再展开到 DOM，
            // 否则会渲染出 node="[object Object]" 属性
            return <a {...rest} target="_blank" rel="noopener noreferrer" />
          },
          table({ node: _node, ...rest }) {
            return (
              <div className="my-4 overflow-x-auto">
                <table {...rest} />
              </div>
            )
          },
        }}
      >
        {children}
      </Markdown>
    </div>
  )
}
