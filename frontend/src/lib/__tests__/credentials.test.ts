import { describe, expect, it } from 'vitest'

import { validatePassword, validateUsername } from '../credentials'

describe('前端预校验', () => {
  it('test_password_counts_code_points_like_server', () => {
    // 3 个 emoji：UTF-16 长度 6，码点 3。后端按码点判 min_length=6，客户端必须同样拒绝
    expect(validatePassword('😀😀😀')).toBe('密码至少 6 个字符')
    expect(validatePassword('😀😀😀😀😀😀')).toBeNull()
  })

  it('test_password_over_72_bytes_rejected', () => {
    // 25 个汉字 = 75 字节，字符数只有 25，必须由字节上限拦住
    expect(validatePassword('密'.repeat(25))).toBe('密码不能超过 72 个字节')
    expect(validatePassword('a'.repeat(72))).toBeNull()
  })

  it('test_username_rules_match_backend', () => {
    expect(validateUsername('ab')).toBe('用户名长度需在 3–32 个字符之间')
    expect(validateUsername('张三丰')).toBe('用户名只能包含字母、数字和下划线')
    expect(validateUsername('valid_name_01')).toBeNull()
  })
})
