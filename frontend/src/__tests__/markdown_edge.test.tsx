import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import MarkdownView from '../components/Markdown'

afterEach(() => cleanup())

describe('Markdown 边界', () => {
  it('未知语言不报错', () => {
    render(<MarkdownView>{'```weirdlang\nx = 1\n```'}</MarkdownView>)
    expect(screen.getByText('weirdlang')).toBeTruthy()
  })

  it('未闭合围栏按代码块渲染', () => {
    const { container } = render(<MarkdownView isStreaming>{'```js\nconst a = 1\n'}</MarkdownView>)
    expect(screen.getByText('js')).toBeTruthy()
    // 高亮把内容拆成多个 span，直接读容器的纯文本
    expect(container.querySelector('pre')?.textContent).toContain('const a = 1')
  })

  it('内联代码与裸 HTML 被转义', () => {
    const { container } = render(
      <MarkdownView>{'行内 `code` 和 <img src=x onerror=alert(1)> 与 <script>alert(2)</script>'}</MarkdownView>,
    )
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('script')).toBeNull()
    expect(screen.getByText('code')).toBeTruthy()
  })

  it('GFM 表格', () => {
    const { container } = render(
      <MarkdownView>{'| 项 | 值 |\n| --- | --- |\n| a | 1 |'}</MarkdownView>,
    )
    expect(container.querySelector('table')).toBeTruthy()
  })
})
