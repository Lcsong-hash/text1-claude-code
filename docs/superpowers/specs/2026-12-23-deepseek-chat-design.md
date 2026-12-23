# DeepSeek 聊天页面 — 设计文档

- 日期：2026-12-23
- 仓库：`deepseek-chat`（本地路径 `C:/Users/29404/deepseek-chat`）
- 交付语言：中文（代码注释、提交信息、README、PR 描述）
- 文档作者：Claude Code（与用户共同确认）

---

## 1. 背景与意图

这是一套**课程/考核项目的交付物**，评分表就是验收清单。因此设计目标不是"能跑起来的 demo"，而是"每一条评分项都能被演示、被复现、被截图证明"。

原始需求：

> 使用 vibe coding 的形式开发一套 DeepSeek 的聊天页面。要求：用户登录注册、SSE 流式对话输出、会话管理（列表/新建/删除/重命名）、支持深度思考和联网搜索、Markdown 的流式渲染、用户可以手动切换 Flash 和 V4 Pro 模型。

两条附加要求决定了本项目的形态：

1. **过程产物要留痕**：规格设计文件 + 计划文档，属于评分项（5 分）。
2. **gitflow 要被 Agent 严格遵守**：main / dev / feature 三级分支，main 不允许直接修改、提交、推送，所有 task 基于 dev 新建 feature 分支，完成后合并回 dev，最后 dev 推送远程并发 PR 合并到 main（10 + 10 + 5 分）。

所以本项目同时是**一个产品**和**一次被记录下来的协作过程**。

### 1.1 评分项对照

| 评分项 | 分值 | 对应交付 |
|---|---|---|
| 前后端分别初始化与配置（React / FastAPI / MySQL） | 5 | §7 目录结构、§8 技术栈、Alembic 初始化迁移 |
| 规格设计文件 + 计划文档 | 5 | 本文件 + `docs/superpowers/plans/` 计划文档 |
| 设计合理 gitflow 并严格遵守 | 10 | §10 分支模型 + pre-push 守卫 + 分支-任务一一对应 |
| 推送 dev、提交 PR 合并 main | 10 | §10 收尾流程（7 个 feature PR + 1 个 dev→main PR） |
| 远程仓库 main 禁删除/禁推送、合并需 PR | 5 | §10.3 `gh api` ruleset 配置 |
| Docker 容器化部署 | 5 | §11 三容器 compose |
| AI 生成前后端 Dockerfile | 5 | §11 多阶段前端 + slim 后端 |
| Docker compose 编排前端/后端/数据库 | 5 | §11 compose 服务与健康检查 |
| 功能全部正常无报错无 bug | 5 | §9 测试策略 + §12 验收脚本 |
| 登录、注册 | 10 | §7.1 鉴权 |
| Markdown 流式渲染 | 5 | §8.4 |
| 深度思考 | 10 | §6 SSE 事件 + §8.3 折叠思考块 |
| 联网搜索 | 10 | §6 `search`/`sources` 事件 + §8.3 搜索状态与来源卡片 |
| 会话管理 | 5 | §7.2 |
| 模型切换 | 5 | §7.3 `model` 参数 + §8.2 工具栏 |

---

## 2. 目标 / 非目标 / 反目标

### 目标
- 注册、登录、登出；会话数据按用户隔离，别人的会话看不到、改不了。
- 一次提问 → 上游流式返回 → 前端逐段渲染，思考过程与正文分开呈现。
- 深度思考开关、联网搜索开关、模型切换都是**真开关**，直接影响发往 DeepSeek 的请求参数。
- 会话列表可新建、重命名、删除；刷新页面后历史完整可恢复。
- 三容器 `docker compose up` 一键起，无需本机装 MySQL。
- 整个过程在 git 历史里可追溯：每个评分功能对应一个 feature 分支和一次 PR。

### 非目标（本期不做）
- 多用户协作、分享链接、公开会话。
- 附件/图片上传、语音输入。
- 数学公式渲染（KaTeX）、Mermaid、导出 PDF。
- 计费面板、token 余额查询。
- 移动端专门适配（响应式在窄屏可用即可，不做原生体验）。
- 全量 CSRF 双提交令牌（见 §12 风险，用 SameSite=Lax 缓解）。
- 水平扩展/多实例：单实例 uvicorn，够演示。

### 反目标（做到这些也算失败）
- 前端直接持 API key 或直连 `api.deepseek.com`——密钥必须只在后端。
- 用假数据/写死的字符串假装流式（必须真连上游、真解析 SSE）。
- 用 `localStorage` 存 token，或把密码明文落库。
- main 分支上出现任何直接提交（哪怕一个 README 修正）。
- 为凑分支数量把一个功能拆成多个空提交分支；分支必须对应可演示的功能。

---

## 3. 已核实的 API 事实（实现时以这些为准）

来源：Context7 `/websites/api-docs_deepseek_zh-cn`（DeepSeek 官方 API 文档）。这些结论决定了后端怎么写，不是推测：

1. **模型名**：`deepseek-flash`、`deepseek-v4-pro`。旧名 `deepseek-v4-flash` 已下线（会按 Flash 计费并由 V4.1-Flash 提供服务）。UI 显示名用 `DeepSeek Flash` / `DeepSeek V4 Pro`。
2. **Base URL**：`https://api.deepseek.com`，OpenAI 兼容，`POST /chat/completions`。
3. **深度思考**：`thinking: {"type":"enabled"|"disabled"}` 显式开关；或 `reasoning_effort: none|low|high|max`（`none` 关闭，默认 high）。两者都给时 `thinking` 优先。**本项目用 `thinking.type` 显式开关**（用户要的是开关，不是强度档位）。
4. **思考流**：流式 chunk 里 `choices[0].delta.reasoning_content` 是思考增量，`delta.content` 是正文增量，二者分别输出。
5. **联网搜索**：在 `tools` 里声明 `{"type":"deepseek_web_search"}`（可选再加 `deepseek_read_url` 读链接）。服务端自行发起搜索，**不需要接第三方搜索 API**。
6. **搜索进度**：流式 chunk 上 `choices[0].server_tool_event`（与 `delta` 同级），一个 chunk 最多一个事件：
   - `step_reasoning_done`（带 `step`）
   - `call_started`（带 `step`、`call`，`call.action` 含 `queries`/`url`）
   - `call_completed`（带 `step`、`call`，含 `status` 与 `sources` 或 `page`/`error`）
7. **来源引用**：最终 chunk 的 `delta` 带 `annotations`（`url_citation`：url/title/start_index/end_index）与完整 `server_tool_calls`；`server_tool_calls[].calls[].sources[]` 含 `url`/`title`/`snippet`/`site_name`/`published_at`。
8. **⚠ 400 陷阱**：请求若带 `tools`（即联网搜索开启），**历史每一轮 assistant 消息的 `reasoning_content` 都必须原样回传**，否则上游返回 400。不带 `tools` 时 `reasoning_content` 可省略、传了也会被忽略。→ 数据库必须存每条助手消息的 `reasoning_content` 与 `server_tool_calls`/`annotations`，并按"是否带 tools"决定拼装方式（见 §5.3）。
9. **结束**：流以 `data: [DONE]` 收尾；`finish_reason` ∈ `stop|length|content_filter|tool_calls|insufficient_system_resource|aborted`；最后一个 chunk 带 `usage`。
10. **max_tokens**：不设时非思考 8K、思考 64K。本项目不显式设置 `max_tokens`，避免截断长回答。

### 3.1 本地环境（已探测）
Node v24.14 / npm 11.9；Python 3.13（conda）；Docker 29.2 + Compose v5.0.2；`gh` 已登录账号 `Lcsong-hash`（有 `repo` 权限）；本机未装 mysql 客户端 → **数据库只跑容器，不做本机安装**。

---

## 4. 方案选择（Approaches）

### 4.1 上游流：原样透传 vs 归一化协议 → **选归一化**

- **A. 透传**：后端把 DeepSeek 的 SSE 原样转发，前端解析 `delta.reasoning_content` / `server_tool_event`。代码最少，但前端与供应商报文格式强绑定；"正在搜索""已思考 N 字"这类状态要前端自己去猜字段；换模型供应商即重构前端。
- **B. 归一化（选定）**：后端消费上游流，翻译成项目自有事件（`reasoning` / `content` / `search` / `sources` / `done` / `error`）。多约 80 行解析，换来：前端只认 6 个事件；联网搜索的进度与来源、思考块字数统计都从结构里直接读；上游报错能被转成可读中文提示（`insufficient_system_resource` 之类不会裸奔到界面）。
- **为什么另一个不行**：深度思考与联网搜索各占 10 分，恰恰依赖这两个扩展字段的可视化；透传会把这些判断散落到前端，改一处要动两处。归一化把解析集中在一处，上游报文变动时只改后端。
- **明确不做 mock 上游**：本项目直接连真实 DeepSeek API（用户持有 key）。不维护假流式回退——它要额外测试、且会让"是否真连了模型"成为可质疑点。

### 4.2 SSE 通道：EventSource vs POST + fetch 读流 → **选 POST + fetch**

- **A. `EventSource`**：最简单，自动重连。但只支持 GET、不能带请求体（`content`/`model`/开关都得塞 query），不能自定义头，且自带重连会在错误时重复请求。
- **B. POST + `fetch` + `ReadableStream`（选定）**：请求体能自然携带 JSON；用 `AbortController` 支持"停止生成"；手动按 `\n\n` 切帧解析 `event:`/`data:`。代价是自己写约 40 行 SSE 解析器（可在 vitest 里单测）。
- 服务端统一响应头：`Content-Type: text/event-stream`、`Cache-Control: no-cache`、`X-Accel-Buffering: no`（nginx 需要，见 §11）。

### 4.3 鉴权：localStorage token vs httpOnly Cookie → **选 httpOnly Cookie**

- **A. `localStorage` + `Authorization` 头**：实现快，但 XSS 可直接读走 token；`EventSource`/图片等场景还得手塞头。
- **B. httpOnly + SameSite=Lax Cookie（选定）**：JWT(HS256, 7 天) 写进 httpOnly cookie，前端 JS 读不到；同源部署（nginx 反代 `/api`）时 Cookie 自动随 `fetch` 走，SSE 也一样。
- CSRF：`SameSite=Lax` 已挡掉绝大多数跨站写请求；本期不做双提交令牌，作为已知取舍记录在 §12。

### 4.4 模型切换：单端点 + `model` 参数 vs 双端点 → **选单端点**

切换就是改请求体里的 `model`。不做 `/api/chat/flash` 这种按模型分路由的设计——那会把"切换"变成"两个功能"，且历史消息跨模型时不连贯。

### 4.5 视觉：高保真仿官网 vs 原创简洁现代风 → **选原创简洁现代风（用户选定）**

布局与 DeepSeek 一致（左侧会话栏 + 中间窄栏对话 + 底部工具条），但配色、圆角、图标自研：中性灰底 + 单一强调色，等宽字体给代码块。不追求逐像素对齐。

---

## 5. 系统结构

### 5.1 目录结构

```
deepseek-chat/
├── .githooks/pre-push              # 拦截 main 的推送
├── .github/PULL_REQUEST_TEMPLATE.md
├── docs/
│   ├── superpowers/specs/2026-12-23-deepseek-chat-design.md   # 本文件
│   ├── superpowers/plans/          # 计划文档（下一步产出）
│   └── gitflow.md                  # 分支规范，供 Agent 与评审者阅读
├── backend/
│   ├── Dockerfile
│   ├── pyproject.toml
│   ├── alembic/ + alembic.ini
│   ├── app/
│   │   ├── main.py                 # 应用装配、CORS、异常处理
│   │   ├── config.py               # pydantic-settings 读环境变量
│   │   ├── db.py                   # async engine / session 依赖
│   │   ├── models.py               # SQLAlchemy 模型
│   │   ├── schemas.py              # 请求/响应模型
│   │   ├── security.py             # bcrypt、JWT 签发校验、当前用户依赖
│   │   ├── api/
│   │   │   ├── auth.py
│   │   │   ├── conversations.py
│   │   │   └── chat.py             # SSE 端点
│   │   └── deepseek/
│   │       ├── client.py           # 上游 HTTP 客户端（httpx 流式）
│   │       ├── sse.py              # 上游 SSE 解析
│   │       └── normalize.py        # 上游 chunk → 项目事件
│   └── tests/
├── frontend/
│   ├── Dockerfile
│   ├── nginx.conf
│   ├── package.json / vite.config.ts / tailwind 配置
│   └── src/
│       ├── main.tsx / App.tsx / router
│       ├── api/client.ts            # fetch 封装、401 跳登录
│       ├── api/stream.ts            # SSE 解析 + 流式 hook
│       ├── store/                   # zustand：auth、conversations、messages
│       ├── components/              # Sidebar、MessageList、ThinkingBlock、
│       │                            # SearchSources、Composer、Markdown
│       └── pages/                   # Login、Register、Chat
├── docker-compose.yml
├── .env.example
├── .gitignore
└── README.md
```

### 5.2 请求链路

```
浏览器 ──POST /api/conversations/{id}/messages (JSON)──▶ nginx ──▶ FastAPI
                                                                   │ 1. 校验 cookie/JWT
                                                                   │ 2. 落库 user 消息
                                                                   │ 3. 拼历史（按是否带 tools 决定 reasoning 回传）
                                                                   │ 4. httpx 流式请求上游
                                                                   ▼
                                                          api.deepseek.com /chat/completions
FastAPI 逐 chunk 解析 → 归一化事件 → 边收边写响应
                                                                   │
浏览器 ◀── text/event-stream (reasoning/content/search/sources/done) ┘
                                                                   
结束时 FastAPI 落库 assistant 消息（content、reasoning_content、sources、usage、finish_reason）
中断时落库部分内容并标记 finish_reason="aborted"
```

### 5.3 历史拼装规则（关键）

生成请求的 `messages` 由服务端从数据库重建，前端不传历史：

- 若本轮 `web_search=false`：`[{role, content}]`，assistant 消息**不带** `reasoning_content`。
- 若本轮 `web_search=true`：assistant 历史消息**带** `reasoning_content`（取库里存的原文，空则 `""`），必要时带 `content`；这是 §3.8 的 400 陷阱。
- `thinking` 只影响本轮生成，不影响历史（未带 tools 时不回传 reasoning 不会被拼接进上下文）。
- 历史长度：本期不截断（演示会话短），在文档里记为已知取舍；若上上下文超限，上游返回错误会以 `error` 事件呈现。

---

## 6. SSE 事件契约（项目自有协议）

响应头见 §4.2。每帧 `event: <name>` + `data: <JSON>` + 空行。

| 事件 | payload | 出现时机 | 前端行为 |
|---|---|---|---|
| `meta` | `{conversation_id, user_message_id, assistant_message_id, model, thinking, web_search}` | 建流后第一帧 | 登记消息 id，占位气泡 |
| `reasoning` | `{delta}` | 思考增量 | 追加到折叠思考块，实时更新字数 |
| `content` | `{delta}` | 正文增量 | 追加到正文，节流后重渲染 Markdown |
| `search` | `{status:"started"\|"completed", queries?:string[], error?:string}` | 收到 `call_started` / `call_completed` | 显示"正在联网搜索…"/勾选完成；并把 queries 显示为查询词 |
| `sources` | `{items:[{url,title,snippet?,site_name?,published_at?}]}` | 流末尾（来自 `sources` 或 `annotations`） | 正文下方来源卡片列表 |
| `done` | `{finish_reason, usage:{prompt_tokens,completion_tokens,total_tokens}, elapsed_ms, title}` | 正常结束 | 关闭流，落库到本地状态 |
| `error` | `{code, message}` | 上游/本地异常 | 气泡内红字提示，停止 loading |
| `ping` | `{}` | 每 15s | 空操作（防止中间层超时断流） |

约定：
- 服务端用 `StreamingResponse`，`media_type="text/event-stream"`；异常已开始流式后只能走 `error` 事件，不能改 HTTP 状态码。
- `done.title`：首轮对话时，若会话标题仍是默认值"新对话"，用用户首条消息截前 20 字作为标题（后端生成，比额外调 API 便宜且确定）。

---

## 7. API 契约

统一前缀 `/api`。认证失败 → `401 {"detail":"未登录"}`；越权访问他人会话 → `404`（不泄露存在性）。错误体统一 `{"detail": string}`。

### 7.1 鉴权（`feature/auth`，10 分）

| 方法 | 路径 | 请求 | 响应 |
|---|---|---|---|
| POST | `/api/auth/register` | `{username, password}` | 201 + Set-Cookie |
| POST | `/api/auth/login` | `{username, password}` | 200 + Set-Cookie |
| POST | `/api/auth/logout` | — | 204 + 清 Cookie |
| GET | `/api/auth/me` | — | `{id, username}` |

规则：
- `username` 3–32 字符（字母/数字/下划线），唯一；`password` 6–72 字节（**bcrypt 上限 72 字节**，超长直接拒绝而不是静默截断）。
- 密码用 `bcrypt` 库直接 `hashpw`（不引 passlib，避免其与 bcrypt 4.x 的兼容问题）。
- JWT：HS256、`sub=user_id`、7 天过期、`JWT_SECRET` 来自环境变量；Cookie 名 `session`，`httpOnly=True, samesite="lax", secure=False`（本地 http 演示），`path="/"`。
- 前端登录/注册失败展示中文原因（用户名已存在 / 密码错误），不区分"用户不存在"与"密码错误"（统一"用户名或密码错误"）。

### 7.2 会话管理（`feature/sessions`，5 分）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/conversations` | 当前用户会话列表，按 `updated_at` 倒序，`[{id,title,updated_at}]` |
| POST | `/api/conversations` | 新建，标题默认"新对话"，返回完整对象 |
| PATCH | `/api/conversations/{id}` | `{title}` 重命名，去首尾空白，1–100 字，空则 400 |
| DELETE | `/api/conversations/{id}` | 硬删除，级联删消息，204 |
| GET | `/api/conversations/{id}/messages` | 历史消息（升序），含 assistant 的 reasoning/sources |

所有查询都带 `user_id` 过滤（`WHERE user_id = :current`），这是隔离的**唯一**手段，统一走一个 `get_owned_conversation()` 依赖，不允许各路由各写一遍。

### 7.3 对话（`feature/sse-chat` + thinking/websearch/model-switch）

```
POST /api/conversations/{id}/messages
Content-Type: application/json
{content: string(1..8000), model: "deepseek-flash"|"deepseek-v4-pro",
 thinking: bool, web_search: bool}
→ 200 text/event-stream（§6）
```

- `model` 白名单校验，非法值 422；默认 `deepseek-flash`。
- 服务端把开关翻译成上游参数：`thinking` → `{"thinking":{"type":"enabled"|"disabled"}}`；`web_search` → `tools:[{"type":"deepseek_web_search"},{"type":"deepseek_read_url"}]`（关闭时不传 `tools`）。
- 同一会话同一时刻只允许一条生成中的流：进程内 `dict[conversation_id, asyncio.Lock]`，冲突返回 `409 {"detail":"该会话正在生成中"}`。

---

## 8. 前端设计

### 8.1 路由与页面
- `/login`、`/register`：居中卡片，无侧栏。
- `/`：聊天主页；未登录访问被重定向到 `/login`（`GET /api/auth/me` 401 即跳转）。
- 无独立"会话详情页"：选中会话通过同页状态切换（`/` + `?c=<id>`），刷新可恢复。

### 8.2 布局
```
┌──────────────┬────────────────────────────────────┐
│ 会话栏 260px │ 顶栏：会话标题（双击可改）｜模型切换  │
│              ├────────────────────────────────────┤
│ [+ 新建对话] │ 消息流（居中 max-w-[760px]）        │
│ ──────────── │  ▸ 深度思考（可折叠，灰字）          │
│ 会话 A   ⋯   │  正文（Markdown）                    │
│ 会话 B   ⋯   │  ├ 联网搜索：正在搜索「…」           │
│ ...          │  └ 来源：3 条卡片                    │
│              ├────────────────────────────────────┤
│ 用户菜单     │ 输入框 + [深度思考][联网搜索] 发送   │
└──────────────┴────────────────────────────────────┘
```
- 模型切换：输入框上方的下拉胶囊（`DeepSeek Flash` / `DeepSeek V4 Pro`），带"更快/更强"一行说明；切换只影响下一轮。
- 会话项右侧 `⋯` 菜单：重命名（inline 输入）、删除（确认弹层）。
- 生成中：发送按钮变"停止"，两个开关与模型下拉置灰（本轮参数不可变）。

### 8.3 思考块与搜索
- 思考块：标题行"已深度思考" + 实时字数；正文浅灰等宽小字，流式中自动展开，`done` 后默认折叠为一行可点击。**不与正文混排**（DeepSeek 官网也分开）。
- 搜索：开启联网且 `web_search=true` 时，正文区上方出现"正在联网搜索…"脉冲条；`search(completed)` 显示查询词；`sources` 到达后在正文下方渲染卡片（站点名 + 标题 + 链接，`target=_blank rel=noopener`）。
- 历史消息回看时同样渲染思考块（折叠态）与来源卡片。

### 8.4 流式渲染
- `api/stream.ts`：`fetch` + `AbortController` + `TextDecoder`；按 `\n\n` 切帧，解析 `event:`/`data:`；`data` 只 `JSON.parse` 一次，失败则丢弃该帧（不让一帧脏数据炸掉整条流）。
- **不逐 token setState**：`reasoning`/`content` 增量写入可变缓冲区，用 `requestAnimationFrame` 合帧刷新（约 60fps 上限，实际内容变化才渲染）。长回答下避免每 token 重解析 Markdown 造成的卡顿。
- Markdown：`react-markdown` + `remark-gfm` + `rehype-highlight`；未闭合的代码围栏由 `react-markdown` 按普通代码块渲染，天然安全；代码块加"复制"按钮。
- 安全性：不启用 `rehype-raw`，HTML 一律转义（防 XSS）。
- 停止生成：点"停止"→ `AbortController.abort()`，保留已收到的内容并标记"已停止"。

### 8.5 状态与数据
- zustand 三个 store：`authStore`（用户）、`conversationStore`（列表/选中/增删改）、`chatStore`（当前消息数组 + 流状态）。理由：比 Context+useReducer 少一层样板，跨组件订阅会话列表更简单。
- 乐观更新：新建会话先插列表头；重命名即时改本地再 PATCH；删除先从列表移除，失败回滚并提示。

---

## 9. 测试策略

- 后端 `pytest` + `pytest-asyncio` + `httpx.ASGITransport`：
  - 鉴权：注册重名、密码过短、错误密码、无 cookie 访问受保护接口 → 401。
  - 会话：跨用户隔离（A 的会话 B 访问 → 404）、重命名校验、级联删除。
  - SSE 归一化：以上游 chunk 样本（含 `reasoning_content`、`server_tool_event`、`annotations`、`[DONE]`）为 fixture，断言产出的项目事件序列正确；`tools` 存在时历史中 assistant 必带 `reasoning_content`。
- 测试库用 SQLite 内存 + 同一套 SQLAlchemy 模型（MySQL 专属类型用 `.with_variant(LONGTEXT(), "mysql")`，见 §12）；不引入真实 MySQL 到单测，集成验证放到 compose 起来之后的手工验收。
- 前端 `vitest`：SSE 分帧解析（半帧、多帧一包、脏 JSON）、节流缓冲合并逻辑。
- 手工验收脚本见 §13；每个 feature PR 的描述里附该分支对应的验收步骤与截图。

---

## 10. 工程流程（gitflow，10 + 10 + 5 分）

### 10.1 分支模型
- `main`：受保护，只接受 PR 合并，**不允许任何直接提交/推送**。
- `dev`：集成分支，feature 合入目标。
- `feature/*`：每个 task 从 `dev` 拉出，完成后 PR 合回 `dev`（不直接 push 到 dev）。

### 10.2 分支与任务映射（每个分支 = 一个可演示功能）
| 顺序 | 分支 | 交付 | 验收动作 |
|---|---|---|---|
| 0 | `dev`（从 `main` 建） | 仓库骨架、文档、分支规范 | `git branch -a` 与 README 可见 |
| 1 | `feature/auth` | 注册/登录/登出/me、Cookie 鉴权 | 注册→登录→刷新仍在线→登出 |
| 2 | `feature/sse-chat` | 对话 SSE + Markdown 流式渲染 | 提问后逐字出现、代码块高亮 |
| 3 | `feature/thinking` | 深度思考开关 + 折叠思考块 | 开关前后对比截图 |
| 4 | `feature/websearch` | 联网搜索开关 + 搜索状态 + 来源卡片 | "搜索今天的新闻" 出卡片 |
| 5 | `feature/sessions` | 列表/新建/重命名/删除 | 四个操作的 GIF/截图 |
| 6 | `feature/model-switch` | 模型下拉、参数透传、白名单校验 | 两个模型回答对比 |
| 7 | `feature/docker` | 两个 Dockerfile + nginx + compose | 干净机器 `docker compose up` |
| 8 | `dev → main` | 收尾 PR | PR 链接 + 合并记录 |

（`feature/sse-chat` 依赖 auth；thinking/websearch/model-switch 可基于 sse-chat 之后按上表顺序叠加，避免同一文件反复冲突。每个分支从最新 `dev` 拉出，不并行开多条同时改同一文件的分支。）

### 10.3 守护手段
- **本地**：`.githooks/pre-push` 检查待推送引用，若目标为 `main` 则拒绝并打印"main 受保护，请走 PR"。启用：`git config core.hooksPath .githooks`。
- **远程**：仓库为**公开仓库**（用户已确认）。用 `gh api` 建仓库 ruleset（`refs/heads/main`），规则包含 `deletion`、`non_fast_forward` 与 `pull_request`（必须走 PR，要求 1 个审批——solo 仓库由仓库管理员自审/或设为 0 并以 PR 记录为准）。若该计划下 ruleset 接口不可用，回退 `PUT /repos/{owner}/{repo}/branches/main/protection`（`enforce_admins` 视演示需要）。两条路径都在计划文档里给出具体命令与验证命令。
- **文档化**：`docs/gitflow.md` 写清上述规则，Plan 文档每步第 0 条都写"确认当前在 feature 分支、`git branch --show-current`"。

### 10.4 提交与 PR 约定
- 提交信息：`<类型>(<范围>): <中文描述>`，类型 `feat|fix|docs|chore|test|refactor`；示例 `feat(auth): 实现注册与登录接口`。
- 每个 PR 使用模板：变更内容 / 对应评分项 / 验收步骤 / 截图 / 自测清单。
- 合并方式：squash merge（保持 dev 历史一条功能一个提交）；最终 `dev → main` 用 merge commit，保留功能提交。
- 已确认：远程仓库**公开**（`Lcsong-hash/deepseek-chat`）。
- 其余机械选择由实现者定：squash merge、solo 仓库自审、`JWT_SECRET` 示例值可被覆盖。

---

## 11. 容器化（5 + 5 + 5 分）

### 11.1 服务
| 服务 | 镜像 | 端口 | 说明 |
|---|---|---|---|
| `db` | `mysql:8.4` | 3306（仅 compose 内网） | `utf8mb4`，volume 持久化，`mysqladmin ping` 健康检查 |
| `backend` | 自建 `python:3.13-slim` | 8000（内网） | 启动脚本：等 db 就绪 → `alembic upgrade head` → `uvicorn` |
| `frontend` | 多阶段 `node:24-alpine` → `nginx:alpine` | 8080→80 | 托管静态页，反代 `/api` → `backend:8000` |

### 11.2 后端 Dockerfile 要点
- 依赖先 `COPY pyproject.toml` 再装包（层缓存）；`--no-cache-dir`。
- 非 root 运行（建 `appuser`）。
- 健康检查走 `GET /api/health`（返回 `{"status":"ok"}`，同时探 DB）。
- 不把 `.env` 打进镜像；密钥通过 compose `env_file`/`environment` 注入。

### 11.3 前端 Dockerfile 要点
- 阶段一 `npm ci && npm run build`；阶段二只拷 `dist` + `nginx.conf`。
- `nginx.conf` 对 SSE 必须：`proxy_buffering off`、`proxy_read_timeout 300s`、`proxy_set_header Connection ""`、`proxy_http_version 1.1`——否则流式会被缓冲成一次性吐字。
- `location /api/` 反代；`client_max_body_size 2m`；静态资源长缓存。

### 11.4 compose 编排
- `db` 带 `healthcheck`；`backend` `depends_on: db: condition: service_healthy`；`frontend` 依赖 backend。
- 环境变量统一走根目录 `.env`（`.env.example` 提交示例，`.env` 进 `.gitignore`）。
- `docker compose up --build` 一条命令起全部；README 写清首次启动约需 1–2 分钟并给出验证 URL。

---

## 12. 关键陷阱与对策

| 陷阱 | 对策 |
|---|---|
| 联网开着时历史不带 `reasoning_content` → 上游 400 | 库存 `reasoning_content`；拼历史时按 `enabled_tools` 分支（§5.3），并有单测锁定 |
| SSE 被 nginx 缓冲，界面一次性出全文 | `proxy_buffering off` + `X-Accel-Buffering: no`；本地直连 uvicorn 与经 nginx 都要验一遍 |
| 每 token 重解析 Markdown 卡顿 | rAF 合帧 + 内容未变不渲染（§8.4） |
| bcrypt 72 字节静默截断导致"长密码都能登" | 注册时校验字节长度，超限返回 400 |
| `EventSource` 无法带请求体 | 选 POST+fetch（§4.2） |
| 生成中重复发送导致上游并发/计费 | 会话级异步锁 + 前端置灰 |
| 用户中途关闭页面/断网 | 上游连接被关闭时落库部分内容并标 `aborted`，下次打开可见半截回答 |
| MySQL `TEXT` 上限 64KB 截断长回答 | 模型字段用 `Text().with_variant(LONGTEXT(), "mysql")`；SQLite 测试用 `Text` |
| JSON 字段 MySQL/SQLite 差异 | SQLAlchemy `JSON` 类型两端通用 |
| 密钥泄露 | 只在后端 `.env`；`.gitignore` 覆盖 `.env`；README 明确"不要把 key 提交"；前端任何位置不出现 key |
| 缺 key 却启动成功，运行时才报错 | `config.py` 启动即校验 `DEEPSEEK_API_KEY` 非空，缺失则明确报错退出（§13 步骤 0） |
| 未登录用户误触发 SSE 端点 | 依赖注入先鉴权，401 在流式开始前返回 |
| CORS | 生产走 nginx 同源，无需 CORS；本地 Vite 开发用 `server.proxy` 转发 `/api`，也不开 CORS |
| 端口冲突（8080 被占） | compose 端口可改 `.env`（`FRONTEND_PORT`）；README 给出排查命令 |
| `main` 被误推 | 本地 hook + 远程 ruleset 双保险（§10.3），并先在有保护的状态下才推 dev |

---

## 13. 验收脚本（给评审者，逐条可执行）

0. 准备环境：`cp .env.example .env`，在 `.env` 填入 `DEEPSEEK_API_KEY`（`JWT_SECRET` 可用示例值，生产应换）。**缺键时后端启动即失败并给出中文提示**，不静默降级——避免"看起来起来了其实连不上上游"。
1. `docker compose up --build` → 浏览器开 `http://localhost:8080`。
2. 注册 `demo/123456` → 自动登录 → 刷新页面仍在线。
3. 新建会话 → 输入"用 Python 写一个快速排序并解释" → 观察：逐字出现、代码块高亮、无卡顿。
4. 打开"深度思考" → 提问"9.11 和 9.9 哪个大" → 折叠块出现思考内容，正文独立。
5. 打开"联网搜索"（同时开思考）→ 问"DeepSeek V4 最新发布的模型" → 出现"正在联网搜索"、查询词与来源卡片。
6. 模型下拉切到 `DeepSeek V4 Pro` → 再问一句 → 响应头/日志显示 `model=deepseek-v4-pro`。
7. 会话 `⋯` → 重命名为"排序算法" → 刷新仍改名；新建第二个会话；删除一个 → 列表更新、消息级联消失。
8. `git log --oneline --graph --all` 显示 7 个 feature 分支与最终合并；GitHub 仓库 Settings → Rules 显示 main 受保护；PR 列表可逐个点开。
9. `docker compose ps` 三容器均 healthy；`docker compose down` 后 `up` 数据仍在（volume）。

---

## 14. 留给实现者的决定

- UI 具体配色/字号/间距在实现时定，只需满足 §4.5 的方向与 §12 的可用性要求。
- 代码高亮主题、图标库（`lucide-react` 或手写 SVG）自选。
- 是否加 `/api/health` 之外的观测（日志格式、请求 id）自选。
- 前端测试覆盖范围到"解析器 + 节流"为止，其余靠手工验收。
- 会话标题自动生成规则的截断长度可调。
