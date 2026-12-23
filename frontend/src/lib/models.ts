/** 模型白名单与显示名，与后端 schema 的 `ChatModel` 一致（spec §7.3）。 */
export const MODEL_OPTIONS = [
  { id: 'deepseek-flash', label: 'DeepSeek Flash', hint: '更快' },
  { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', hint: '更强' },
] as const

/** 可选的模型 id。 */
export type ModelId = (typeof MODEL_OPTIONS)[number]['id']
