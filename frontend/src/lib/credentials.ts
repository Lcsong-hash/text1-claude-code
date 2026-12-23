/** 与后端保持一致的前端预校验，先把明显不合法的输入用中文提示拦在本地。 */

/** 返回中文错误提示；合法时返回 null。 */
export function validateUsername(username: string): string | null {
  if (!username) {
    return '请输入用户名'
  }
  if (username.length < 3 || username.length > 32) {
    return '用户名长度需在 3–32 个字符之间'
  }
  if (!/^[A-Za-z0-9_]+$/.test(username)) {
    return '用户名只能包含字母、数字和下划线'
  }
  return null
}

/** 注册用：密码至少 6 个字符，且不超过 bcrypt 的 72 字节上限。 */
export function validatePassword(password: string): string | null {
  if (!password) {
    return '请输入密码'
  }
  // 后端按码点（pydantic 的字符数）判断下限，emoji 等代理对必须算 1 个字符
  if ([...password].length < 6) {
    return '密码至少 6 个字符'
  }
  if (new TextEncoder().encode(password).length > 72) {
    return '密码不能超过 72 个字节'
  }
  return null
}

/** 登录用：只检查非空，具体对错交给后端统一提示。 */
export function validateLoginInput(username: string, password: string): string | null {
  if (!username.trim()) {
    return '请输入用户名'
  }
  if (!password) {
    return '请输入密码'
  }
  return null
}
