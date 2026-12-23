# DeepSeek 聊天页面 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付一套可演示、可评分的 DeepSeek 聊天页面：React 前端 + FastAPI 后端 + MySQL，SSE 流式对话，深度思考 / 联网搜索 / 模型切换三个真开关，会话管理，Docker 三容器一键启动，全过程严格遵守 gitflow。

**Architecture:** 后端消费 DeepSeek 的 SSE 流并归一化成项目自有事件（`meta`/`reasoning`/`content`/`search`/`sources`/`done`/`error`/`ping`），前端用 POST+fetch 读流、按帧节流渲染 Markdown。鉴权用 httpOnly Cookie + JWT。会话与消息按 `user_id` 隔离，历史由后端从库重建（联网开启时必须回传 `reasoning_content`）。

**Tech Stack:** React 19 + TypeScript + Vite + Tailwind + zustand + react-markdown/remark-gfm/rehype-highlight；FastAPI + SQLAlchemy 2.0 async + aiomysql + Alembic + httpx + bcrypt + PyJWT；MySQL 8.4；nginx；Docker Compose。

**Spec:** `docs/superpowers/specs/2026-12-23-deepseek-chat-design.md`

## Global Constraints

- 仓库：`git@github.com:Lcsong-hash/text1-claude-code.git`（公开）。本地路径 `C:/Users/29404/text1-claude-code`。
- 分支：`main`（受保护）、`dev`（集成）、`feature/*`（每个任务一条）。**任何任务开始前必须先 `git branch --show-current` 确认自己在正确的 feature 分支上。**
- 禁止：向 `main` 直接提交、推送、修改；feature 分支直接 push 到 `dev`（一律走 PR）。
- 唯一例外：仓库初始化时 `main` 尚无任何提交，用 GitHub Contents API 建一个 README 作为 bootstrap（本地 git 从不推 main）。此例外写入 `docs/gitflow.md`。
- 提交信息：`<类型>(<范围>): <中文描述>`，类型 ∈ `feat|fix|docs|chore|test|refactor`。
- 所有面向用户的文案、注释、README、PR 描述为中文。
- 模型 ID 白名单：`deepseek-flash`、`deepseek-v4-pro`（默认 `deepseek-flash`）。上游 base URL `https://api.deepseek.com`。
- 深度思考 → `thinking: {"type": "enabled"|"disabled"}`。联网 → `tools: [{"type":"deepseek_web_search"},{"type":"deepseek_read_url"}]`，关闭时不传 `tools`。
- **密钥**：`DEEPSEEK_API_KEY` 只出现在本地 `.env`（已 gitignore）与运行时环境变量。任何提交、镜像、前端代码中不得出现。
- 密码 6–72 **字节**（bcrypt 上限），用户名 3–32 字符，消息 1–8000 字符。
- 不引入 mock 上游、不引 passlib、不启用 `rehype-raw`、不引第三方搜索 API。
- 测试：后端 `pytest`（SQLite 内存库）；前端 `vitest`。真实 MySQL 只在 compose 验收。

## Review Focus

以下 5 类输入/故障不写在任何 task 的成功路径里，但会直接伤到使用者；各自在所属 task 补一条测试：

1. **空白或纯空格的消息**：用户手滑按回车发送 → 必须被拒（400），不能落库也不能发起上游请求。（Task 5）
2. **流的某一帧 JSON 脏/截断**：中间层或上游偶发坏帧 → 丢弃该帧，流继续，界面不白屏也不卡死。（Task 6）
3. **超 72 字节的密码**：bcrypt 会静默截断，导致"任何 72 字节相同前缀都能登录" → 注册时直接拒绝。（Task 2）
4. **同一会话并发两次发送**：双击/多标签页 → 第二次返回 409，不产生两条并行流与重复计费。（Task 5）
5. **nginx 把 SSE 缓冲成一次性输出**：容器化后界面"卡住十秒然后全文蹦出" → `proxy_buffering off` + `X-Accel-Buffering: no`，并在 Task 16 实测。（Task 15/16）

---

## 文件结构

后端 `backend/`：

| 文件 | 职责 |
|---|---|
| `app/config.py` | 读环境变量，启动即校验 `DEEPSEEK_API_KEY` |
| `app/db.py` | async engine、session、`get_db` 依赖 |
| `app/models.py` | `User` / `Conversation` / `Message` |
| `app/schemas.py` | 请求/响应模型 |
| `app/security.py` | bcrypt、JWT、Cookie、`get_current_user` |
| `app/api/auth.py` | 注册/登录/登出/me |
| `app/api/conversations.py` | 会话 CRUD + 消息历史 |
| `app/api/chat.py` | SSE 端点、并发锁、落库 |
| `app/api/deps.py` | `get_owned_conversation`（隔离的唯一入口） |
| `app/deepseek/client.py` | httpx 流式上游调用 |
| `app/deepseek/sse.py` | 上游 SSE 文本 → chunk dict 迭代器 |
| `app/deepseek/normalize.py` | chunk → 项目事件（纯函数，主要被测对象） |

前端 `frontend/src/`：

| 文件 | 职责 |
|---|---|
| `api/client.ts` | fetch 封装、401 跳转 |
| `api/stream.ts` | `parseSSE` 纯函数 + `streamChat` |
| `store/authStore.ts` / `conversationStore.ts` / `chatStore.ts` | 三块状态 |
| `components/Sidebar.tsx` | 会话列表、新建、重命名、删除 |
| `components/MessageList.tsx` / `Markdown.tsx` | 消息流与 Markdown |
| `components/ThinkingBlock.tsx` / `SearchPanel.tsx` | 思考折叠块、搜索状态与来源卡片 |
| `components/Composer.tsx` | 输入框、两个开关、模型下拉、停止 |
| `pages/Login.tsx` / `Register.tsx` / `Chat.tsx` | 页面 |

---

## Task 0：仓库与流程骨架（分支 `dev`）

**Files:**
- Create: `README.md`、`.gitignore`、`docs/gitflow.md`、`.github/PULL_REQUEST_TEMPLATE.md`、`.githooks/pre-push`、`.env.example`
- 已在本地: `docs/superpowers/specs/2026-12-23-deepseek-chat-design.md`、本计划

**Interfaces:**
- Produces: 分支模型、受保护 main、可用的 PR 工作流；后续所有 task 依赖它。

- [x] **Step 1: 用 Contents API 在 main 上建 bootstrap README**（已执行）

用 Python 组 JSON 传体，避免 Windows 下中文经 shell 传输时的编码问题：

```bash
python -c "
import base64,json,subprocess
p = r'C:/Users/29404/text1-claude-code/.bootstrap-readme.md'
content = base64.b64encode(open(p,'rb').read()).decode()
body = json.dumps({'message':'chore: 初始化仓库','content':content})
subprocess.run(['gh','api','-X','PUT','repos/Lcsong-hash/text1-claude-code/contents/README.md','--input','-'],input=body,text=True)
"
```
预期：`git fetch origin` 后出现 `origin/main`。**注意 `gh api` 端点参数不要带前导 `/`**，Windows 下会被 Git Bash 改写成文件系统路径（报 `invalid API endpoint: "D:/Git/..."`）。

- [x] **Step 2: 克隆到本地并建立 dev 分支**（已执行；目录为 `C:/Users/29404/text1-claude-code`）

```bash
cd /c/Users/29404 && git clone git@github.com:Lcsong-hash/text1-claude-code.git
cd /c/Users/29404/text1-claude-code && git checkout -b dev origin/main && git push -u origin dev
```
预期：`git branch -a` 显示 `main`、`dev`、`origin/main`、`origin/dev`。

- [x] **Step 3: 配置 main 保护（ruleset，失败则回退 branch protection）**（已执行，ruleset id `30280037`）

**字段名是 `conditions.ref_name.include`，不是 `conditions.ref.include`**——写错会得到 HTTP 500 而错误体为空。`-f` 的数组语法会互相覆盖，必须传 JSON 文件：

```bash
cat > ruleset.json <<'JSON'
{
  "name": "保护 main",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["refs/heads/main"], "exclude": [] } },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    { "type": "pull_request", "parameters": {
        "required_approving_review_count": 0,
        "dismiss_stale_reviews_on_push": false,
        "require_code_owner_review": false,
        "require_last_push_approval": false,
        "required_review_thread_resolution": false,
        "allowed_merge_methods": ["merge", "squash", "rebase"] } }
  ]
}
JSON
cat ruleset.json | gh api -X POST repos/Lcsong-hash/text1-claude-code/rulesets --input - \
  --jq '{id,name,enforcement,rules:[.rules[].type]}'
```
预期：`{"enforcement":"active","id":<n>,"name":"保护 main","rules":["deletion","non_fast_forward","pull_request"]}`。

用 API 校验（**不要实际推 main 验证**）：

```bash
gh api repos/Lcsong-hash/text1-claude-code/rulesets/<id> \
  --jq '{name,enforcement,conditions:.conditions.ref_name.include,rules:[.rules[].type]}'
```

若接口报 403/422（计划不支持），回退到旧版保护接口：

```bash
cat > protection.json <<'JSON'
{
  "required_status_checks": null,
  "enforce_admins": true,
  "required_pull_request_reviews": { "required_approving_review_count": 0 },
  "restrictions": null,
  "allow_force_pushes": false,
  "allow_deletions": false
}
JSON
gh api -X PUT repos/Lcsong-hash/text1-claude-code/branches/main/protection \
  --input protection.json -H "Accept: application/vnd.github+json"
```
（`restrictions: null` 表示不限制推送人；禁删与禁强推由后两个字段管。）
两条都失败则记录到 `docs/gitflow.md` 的"待人工确认"并告知用户。

- [x] **Step 4: 写 `.gitignore`**（已执行）

内容必须包含：`.env`、`*.env`（保留 `.env.example`）、`__pycache__/`、`.venv/`、`node_modules/`、`dist/`、`*.db`、`.pytest_cache/`、`.ruff_cache/`。

- [x] **Step 5: 写 `.githooks/pre-push` 并启用**（已执行）

脚本逻辑：遍历 stdin 的 `<local ref> <local sha> <remote ref> <remote sha>`，若 `remote ref` 为 `refs/heads/main` 则打印"main 受保护，请走 PR"并 `exit 1`。

```bash
git config core.hooksPath .githooks && chmod +x .githooks/pre-push
```
Windows 默认 `core.fileMode=false`，可执行位不会进 git；需：

```bash
git config core.fileMode true
git update-index --chmod=+x .githooks/pre-push
```
验证：`git push origin dev:main` 必须被本地 hook 拒绝（预期 exit 1，输出中文提示）。
**不要用 `--no-verify` 绕过 hook 去试远程那层**——那属于故意绕过项目自己的保护规则；远程保护用 Step 3 的 API 校验即可。

- [x] **Step 6: 写 `.env.example`、`docs/gitflow.md`、PR 模板**（已执行）

`.env.example` 键：`MYSQL_ROOT_PASSWORD`、`MYSQL_DATABASE=deepseek_chat`、`MYSQL_USER`、`MYSQL_PASSWORD`、`DATABASE_URL`、`JWT_SECRET`、`DEEPSEEK_API_KEY=sk-请填写`、`DEEPSEEK_BASE_URL=https://api.deepseek.com`、`FRONTEND_PORT=8080`。

`docs/gitflow.md`：分支模型、bootstrap 例外、每个 feature 的 PR 流程、hook 与 ruleset 的验证命令。

PR 模板：变更内容 / 对应评分项 / 验收步骤 / 截图 / 自测清单。

- [x] **Step 7: 提交并推送 dev**（已执行）

```bash
git add -A && git commit -m "chore(仓库): 初始化工程骨架、文档与 gitflow 约定"
git push -u origin dev
```

- [x] **Step 8: 开 PR（dev → main 的第一次）并合并**（已执行，PR #1）

```bash
gh pr create --base main --head dev --title "chore: 初始化工程骨架与文档" --body "..."
gh pr merge 1 --squash --delete-branch=false
```
预期：PR 合并后 `main` 上有骨架。此后 `dev` 每次都从 `main` 同步：`git checkout dev && git pull origin dev`。

**Task 0 已完成。** 实际产物比计划多两个文件：`.gitattributes`（统一 LF）与 `README.md`（完整版，非 bootstrap 占位）。

---

## Task 1：后端工程 + 配置 + 数据模型 + 迁移（分支 `feature/auth`）

**Files:**
- Create: `backend/pyproject.toml`、`backend/app/__init__.py`、`backend/app/config.py`、`backend/app/db.py`、`backend/app/models.py`、`backend/alembic.ini`、`backend/alembic/env.py`、`backend/alembic/versions/0001_initial.py`、`backend/tests/conftest.py`、`backend/tests/test_models.py`

**Interfaces:**
- Produces: `settings`（`Settings` 实例）、`Base`、`async_session_maker`、`get_db() -> AsyncSession`、`User`/`Conversation`/`Message` ORM 类（字段见下）、可跑的 `alembic upgrade head`。

- [ ] **Step 1: 建分支**

```bash
git checkout dev && git pull origin dev && git checkout -b feature/auth
```

- [ ] **Step 2: 写依赖与配置**

`pyproject.toml` 依赖：`fastapi`、`uvicorn[standard]`、`sqlalchemy[asyncio]>=2`、`aiomysql`、`alembic`、`httpx`、`bcrypt`、`pyjwt`、`pydantic-settings`、`python-multipart`；dev：`pytest`、`pytest-asyncio`、`pytest-cov`、`ruff`。

`app/config.py` 关键签名：

```python
class Settings(BaseSettings):
    database_url: str
    jwt_secret: str
    deepseek_api_key: str
    deepseek_base_url: str = "https://api.deepseek.com"
    jwt_expire_minutes: int = 7 * 24 * 60
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")
    @field_validator("deepseek_api_key")
    @classmethod
    def not_empty(cls, v: str) -> str: ...  # 空则 raise ValueError("缺少 DEEPSEEK_API_KEY")
settings = Settings()
```

- [ ] **Step 3: 写模型**

```python
class User(Base): __tablename__ = "users"; id; username: str unique index; password_hash: str; created_at
class Conversation(Base): id; user_id FK(users.id, ondelete="CASCADE"); title: str(100); created_at; updated_at
class Message(Base): id; conversation_id FK(ondelete="CASCADE"); role: str; content: Text 变体; reasoning_content: Text 变体 nullable;
                      sources: JSON nullable; server_tool_calls: JSON nullable; usage: JSON nullable;
                      finish_reason: str nullable; model: str; thinking: bool; web_search: bool; created_at
```
长文本字段统一 `Text().with_variant(LONGTEXT(), "mysql")`（`LONGTEXT` 从 `sqlalchemy.dialects.mysql` 导入）。

- [ ] **Step 4: 写测试 `tests/test_models.py`**

测试名与断言：
- `test_create_user_and_conversation_cascade`：建 user + conversation + message，删 conversation 后 message 计数为 0（验证级联）。
- `test_message_accepts_long_text`：写入 200KB 字符串后读回长度一致（验证 LONGTEXT 变体）。
- `test_conversation_ordered_by_updated_at`：两条会话，更新一条后按其倒序返回。

`conftest.py` 提供 `async_engine`（`sqlite+aiosqlite:///:memory:`，`StaticPool`）、`session` fixture、`client` fixture（`httpx.AsyncClient(transport=ASGITransport(app=app))`）。

- [ ] **Step 5: 跑测试确认失败**

Run: `cd backend && pytest tests/test_models.py -v`
Expected: FAIL（`NameError: Base` / 无 `conversations` 表）。

- [ ] **Step 6: 跑测试确认通过**

Run: `pytest tests/test_models.py -v` → 3 passed。

- [ ] **Step 7: 初始化 Alembic 并生成首个迁移**

```bash
alembic init alembic   # 若已存在则跳过
# 修改 env.py：从 app.models 导入 Base、从 app.config 读 settings.database_url，支持 async
alembic revision --autogenerate -m "初始表结构 users conversations messages"
```
校验迁移可跑（用临时 SQLite 或本地 MySQL 容器均可）：
```bash
docker run --rm -e MYSQL_ROOT_PASSWORD=root -e MYSQL_DATABASE=x -p 13306:3306 -d mysql:8.4
DATABASE_URL="mysql+aiomysql://root:root@127.0.0.1:13306/x" alembic upgrade head
```
Expected: `Running upgrade -> 0001`。

- [ ] **Step 8: 提交**

```bash
git add backend && git commit -m "feat(后端): 工程初始化、配置、数据模型与首个迁移"
```

---

## Task 2：注册 / 登录 / 登出 / me（分支 `feature/auth`）

**Files:**
- Create: `backend/app/security.py`、`backend/app/schemas.py`、`backend/app/api/__init__.py`、`backend/app/api/auth.py`；Modify: `backend/app/main.py`（本 task 新建）
- Test: `backend/tests/test_auth.py`

**Interfaces:**
- Consumes: `get_db()`、`User`、`settings`
- Produces:
  - `hash_password(plain: str) -> str`、`verify_password(plain: str, hashed: str) -> bool`
  - `create_token(user_id: int) -> str`、`decode_token(token: str) -> int`
  - `set_session_cookie(response: Response, token: str) -> None`、`clear_session_cookie(response: Response) -> None`
  - `get_current_user(...) -> User`（FastAPI 依赖，401 时 `detail="未登录"`）
  - 路由前缀 `/api/auth`，`GET /api/health` 返回 `{"status":"ok"}`

- [ ] **Step 1: 写失败测试 `tests/test_auth.py`**

测试与断言：
- `test_register_sets_cookie_and_returns_user`：POST 合法用户名密码 → 201，`json()["username"]` 正确，响应头 `set-cookie` 含 `session=` 且含 `HttpOnly`。
- `test_register_duplicate_username_400`：同名再注册 → 400，`detail` 含"已存在"。
- `test_register_password_over_72_bytes_400`：`"a"*73` → 400（**Review Focus 3**）。
- `test_register_password_too_short_422`：`"12345"` → 422。
- `test_login_wrong_password_401_generic`：错误密码 → 401，`detail == "用户名或密码错误"`。
- `test_login_unknown_user_same_message`：不存在的用户 → 401，`detail` 与上一条完全相同。
- `test_me_without_cookie_401` / `test_me_with_cookie_returns_user`。
- `test_logout_clears_cookie`：204，`set-cookie` 的 `Max-Age=0`。

- [ ] **Step 2: 跑测试确认失败**

Run: `pytest tests/test_auth.py -v` → FAIL（404 / 未定义路由）。

- [ ] **Step 3: 实现 security.py**

`hash_password` 用 `bcrypt.hashpw(plain.encode(), bcrypt.gensalt()).decode()`；`verify_password` 用 `bcrypt.checkpw` 并对非法 hash 返回 False（避免异常外泄）。`create_token` 用 `jwt.encode({"sub": str(user_id), "exp": ...}, settings.jwt_secret, algorithm="HS256")`。`decode_token` 失败抛自定义 `AuthError`。

- [ ] **Step 4: 实现 schemas 与路由**

`RegisterIn`/`LoginIn` 用 pydantic 校验：`username: str = Field(min_length=3, max_length=32, pattern=r"^[A-Za-z0-9_]+$")`、`password: str = Field(min_length=6)`，并在路由内校验 `len(password.encode()) <= 72`。`UserOut` 含 `id`/`username`。

注册：查重（唯一约束冲突也转 400）→ 建 user → 签 token → `set_session_cookie`。
登录：查 user → `verify_password` → 同一句错误文案。
`get_current_user`：从 cookie 取 token → decode → 查库 → 401。

Cookie 参数：`key="session"`、`httponly=True`、`samesite="lax"`、`secure=False`、`path="/"`、`max_age=settings.jwt_expire_minutes*60`。

- [ ] **Step 5: 装配 main.py**

创建 app、注册 auth 路由、`/api/health`（执行 `SELECT 1`，异常返回 503 `{"status":"unavailable"}`）。

- [ ] **Step 6: 跑测试确认通过**

Run: `pytest tests/test_auth.py -v` → 全部 PASS。

- [ ] **Step 7: 提交**

```bash
git add backend && git commit -m "feat(鉴权): 注册、登录、登出与会话 Cookie"
```

---

## Task 3：前端工程 + 登录注册页（分支 `feature/auth`）

**Files:**
- Create: `frontend/`（Vite 脚手架）、`src/api/client.ts`、`src/store/authStore.ts`、`src/pages/Login.tsx`、`src/pages/Register.tsx`、`src/main.tsx`、`src/App.tsx`、Tailwind 配置
- Test: `frontend/src/api/__tests__/client.test.ts`

**Interfaces:**
- Consumes: Task 2 的 `/api/auth/*`
- Produces: `api<T>(path, init?): Promise<T>`（401 时清 store 并跳 `/login`）、`useAuthStore`（`user`, `login`, `register`, `logout`, `loadMe`）、路由 `/login` `/register` `/`。

- [ ] **Step 1: 建前端工程**

```bash
cd frontend && npm create vite@latest . -- --template react-ts && npm i
npm i react-router-dom zustand react-markdown remark-gfm rehype-highlight
npm i -D tailwindcss @tailwindcss/postcss tailwind-merge vitest jsdom @testing-library/react
```
`vite.config.ts` 加 `server.proxy = { "/api": { target: "http://127.0.0.1:8000", changeOrigin: true } }`（不开 CORS）。

- [ ] **Step 2: 写失败测试**

`client.test.ts`：
- `test_api_sends_json_and_parses_response`
- `test_api_on_401_redirects_to_login`（mock `window.location`/store 调用）
- `test_api_propagates_detail_message_on_400`：断言抛出的 Error message 等于后端 `detail`。

- [ ] **Step 3: 跑测试确认失败** — `npx vitest run` → FAIL。

- [ ] **Step 4: 实现 `api/client.ts`**

`api<T>` 用 `credentials: "include"`；非 2xx 时读 `json().detail` 抛 `ApiError(status, detail)`；401 时清 store 并 `location.assign("/login")`。

- [ ] **Step 5: 实现页面与 store**

登录/注册页：居中卡片、用户名+密码、提交按钮 loading 态、错误红字（直接显示后端 `detail`）。成功后跳 `/`。

- [ ] **Step 6: 跑测试确认通过** — `npx vitest run` → PASS。

- [ ] **Step 7: 手工验收**：起后端 `uvicorn app.main:app --reload`，起前端 `npm run dev`，`http://localhost:5173` 注册→刷新仍在线→登出。

- [ ] **Step 8: 提交并开 PR**

```bash
git add frontend && git commit -m "feat(前端): 工程初始化、登录注册页与请求封装"
git push -u origin feature/auth
gh pr create --base dev --head feature/auth --title "feat: 用户登录与注册" --body "对应评分项：登录、注册（10 分）。验收：注册→自动登录→刷新仍在线→登出。截图见 PR。"
```
用户确认 PR 内容后 `gh pr merge --squash`。

---

## Task 4：上游客户端 + SSE 归一化（分支 `feature/sse-chat`）

**Files:**
- Create: `backend/app/deepseek/__init__.py`、`client.py`、`sse.py`、`normalize.py`、`backend/tests/fixtures/stream_basic.jsonl`、`backend/tests/test_normalize.py`

**Interfaces:**
- Produces:
  - `iter_sse_lines(response: httpx.Response) -> AsyncIterator[dict]`（逐个 `data:` 解析为 dict，遇 `[DONE]` 停止）
  - `class StreamState`：`reasoning: str`、`content: str`、`sources: list[dict]`、`annotations: list[dict]`、`server_tool_calls: list[dict]`、`finish_reason: str | None`、`usage: dict | None`
  - `normalize_chunk(chunk: dict, state: StreamState) -> list[tuple[str, dict]]`（纯函数，返回 `(事件名, payload)` 列表）
  - `async def stream_chat(messages, *, model, thinking, web_search) -> AsyncIterator[dict]`

- [ ] **Step 1: 建分支** `git checkout dev && git pull && git checkout -b feature/sse-chat`

- [ ] **Step 2: 写失败测试 `tests/test_normalize.py`**

fixture `stream_basic.jsonl` 每行一个上游 chunk，覆盖：首帧 `delta.role`、若干 `delta.content`、一个带 `delta.reasoning_content` 的 chunk、一个 `server_tool_event: call_started`、一个 `server_tool_event: call_completed`（含 `sources`）、末帧带 `annotations` 与 `usage` 与 `finish_reason: stop`、`[DONE]`。

测试：
- `test_content_delta_becomes_content_event`：喂正文 chunk → 返回 `[("content", {"delta": "Hello"})]`。
- `test_reasoning_delta_becomes_reasoning_event`。
- `test_call_started_emits_search_started`：断言 `("search", {"status":"started","queries":[...]})`。
- `test_call_completed_emits_search_completed`。
- `test_sources_event_collected_from_server_tool_calls`：喂含 sources 的 chunk 后 `state.sources` 长度为 2，且 `normalize_chunk` 在末帧产出 `("sources", {"items":[...]})`。
- `test_annotations_become_sources_when_no_server_tool_calls`：只有 `annotations` 时同样产出 `sources`。
- `test_final_chunk_emits_done_with_usage`：`("done", {"finish_reason":"stop","usage":{...}})`。
- `test_dirty_line_is_skipped_by_iter_sse_lines`：给一行 `data: {bad` → 迭代器跳过不抛异常（**Review Focus 2** 的后端侧）。
- `test_empty_delta_produces_no_event`。

- [ ] **Step 3: 跑测试确认失败** — `pytest tests/test_normalize.py -v` → FAIL。

- [ ] **Step 4: 实现 sse.py**

`iter_sse_lines`：按行读，跳过空行与 `event:`/`id:` 行，`data:` 去前缀后 `json.loads`；`ValueError` 捕获后 `continue`；遇 `[DONE]` `return`。

- [ ] **Step 5: 实现 normalize.py**

`normalize_chunk` 依次处理：`delta.reasoning_content` → `reasoning`；`delta.content` → `content`；`choice.server_tool_event` 按 §6 表映射为 `search`；末帧（`finish_reason` 非空）时把 `state.sources`（来源：`server_tool_calls[].calls[].sources`，无则 `annotations`）产出 `sources`，再产出 `done`（含 `usage`、`finish_reason`、`elapsed_ms` 由调用方传入或 state 记录）。空字符串增量不产出事件。

- [ ] **Step 6: 实现 client.py**

`stream_chat` 构造 payload：`{"model", "messages", "stream": True}`，按开关加 `thinking` 与 `tools`；`httpx.AsyncClient(timeout=httpx.Timeout(connect=10, read=None))` 用 `client.stream("POST", ...)`；非 200 读 body 抛 `UpstreamError(status, body)`。**不在日志里打印 payload 之外的鉴权头。**

- [ ] **Step 7: 跑测试确认通过** — `pytest tests/test_normalize.py -v` → PASS。

- [ ] **Step 8: 提交** `git commit -m "feat(流式): 上游客户端与 SSE 归一化"`

---

## Task 5：SSE 端点、历史拼装与落库（分支 `feature/sse-chat`）

**Files:**
- Create: `backend/app/api/conversations.py`、`backend/app/api/deps.py`、`backend/app/api/chat.py`；Modify: `backend/app/main.py`
- Test: `backend/tests/test_chat_api.py`

**Interfaces:**
- Consumes: Task 1 的模型、Task 2 的 `get_current_user`、Task 4 的 `stream_chat`/`normalize_chunk`
- Produces:
  - `get_owned_conversation(conversation_id, user, db) -> Conversation`（不存在或非本人 → 404 `"会话不存在"`）
  - `build_history(messages: list[Message], *, include_reasoning: bool) -> list[dict]`
  - `POST /api/conversations/{id}/messages` → `text/event-stream`

- [ ] **Step 1: 写失败测试 `tests/test_chat_api.py`**

用 `monkeypatch` 替换 `stream_chat` 为一个返回固定 chunk 列表的 async 生成器，避免真连上游。

- `test_blank_content_rejected_400`：`content: "   "` → 400（**Review Focus 1**）。
- `test_invalid_model_rejected_422`：`model: "gpt-4"` → 422。
- `test_sse_emits_meta_then_content`：读响应对，断言第一事件为 `meta`，其后含 `content`。
- `test_assistant_message_persisted_with_reasoning`：流结束后查库，assistant 行 `reasoning_content` 非空、`content` 正确、`usage` 非空。
- `test_history_includes_reasoning_when_web_search_enabled`：**Review Focus/§3.8 核心** —— 构造一轮带 reasoning 的 assistant 历史，本轮 `web_search=true`，断言发给上游的 `messages` 中该 assistant 项含 `reasoning_content` 键。
- `test_history_omits_reasoning_when_web_search_disabled`：同上但 `web_search=false`，断言不含该键。
- `test_concurrent_send_returns_409`：用事件阻塞第一个流，第二个请求 → 409（**Review Focus 4**）。
- `test_other_users_conversation_404`。

- [ ] **Step 2: 跑测试确认失败**。

- [ ] **Step 3: 实现 deps.py** — 单点隔离：`select(Conversation).where(id==..., user_id==current.id)`，查不到 404。

- [ ] **Step 4: 实现 conversations.py 的最小化版本**

本 task 只需 `POST /api/conversations`（新建，标题"新对话"）与 `GET /api/conversations/{id}/messages`，供 chat 端点使用；完整 CRUD 留给 Task 11。

- [ ] **Step 5: 实现 chat.py**

流程：校验内容（`strip()` 后长度 1–8000，否则 400）→ 校验 model 白名单（422）→ `get_owned_conversation` → 会话锁（进程内 `dict[int, asyncio.Lock]`，`locked()` 检测冲突返回 409）→ 落库 user 消息 → `build_history` → 生成 assistant 占位行（先 commit 拿 id）→ `StreamingResponse` 生成器：

```
yield meta; async for chunk in stream_chat(...): for (ev, data) in normalize_chunk(chunk, state): yield format(ev, data); yield ping 每 15s（用 asyncio.wait_for 包裹的间隔判断）
结束：更新 assistant 行（content/reasoning/sources/usage/finish_reason）、会话 updated_at、首轮标题截取
异常：yield error 事件；仍落库已收到的部分内容并标 finish_reason="aborted"
```

`format(event, data)` 返回 `f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"`。响应头 `Cache-Control: no-cache`、`X-Accel-Buffering: no`。

- [ ] **Step 6: 跑测试确认通过**。

- [ ] **Step 7: 手工验收**：用 curl 发一条请求，观察事件流：

```bash
curl -N -X POST http://127.0.0.1:8000/api/conversations/1/messages -b "session=..." -H 'Content-Type: application/json' -d '{"content":"你好","model":"deepseek-flash","thinking":false,"web_search":false}'
```

- [ ] **Step 8: 提交** `git commit -m "feat(对话): SSE 端点、历史拼装与消息落库"`

---

## Task 6：前端流式解析 + 对话页 + Markdown 渲染（分支 `feature/sse-chat`）

**Files:**
- Create: `frontend/src/api/stream.ts`、`src/api/__tests__/stream.test.ts`、`src/store/conversationStore.ts`、`src/store/chatStore.ts`、`src/pages/Chat.tsx`、`src/components/MessageList.tsx`、`src/components/Markdown.tsx`、`src/components/Composer.tsx`、`src/components/ThinkingBlock.tsx`

**Interfaces:**
- Consumes: Task 5 的事件契约（§6）
- Produces: `parseSSE(buffer: string) -> {events: {event: string, data: any}[], rest: string}`；`streamChat({conversationId, body, onEvent, signal}): Promise<void>`；`useChatStore`（`messages`, `streaming`, `send`, `stop`）。

- [ ] **Step 1: 写失败测试 `stream.test.ts`**

- `test_parse_single_frame`
- `test_parse_multiple_frames_in_one_chunk`
- `test_parse_incomplete_frame_returns_rest`：断言 `rest` 保留未闭合部分，下次拼上后能解析。
- `test_dirty_json_frame_is_skipped`：`data: {oops` → 事件数组中不含该项，其余正常（**Review Focus 2** 前端侧）。
- `test_crlf_and_lf_both_supported`。

- [ ] **Step 2: 跑测试确认失败**。

- [ ] **Step 3: 实现 stream.ts**

`parseSSE` 按 `/\r?\n\r?\n/` 切帧；每帧内解析 `event:` 与 `data:`（`data` 可能多行，按 `\n` 拼接）；`JSON.parse` 失败跳过。`streamChat` 用 `fetch(..., {signal})`，`reader.read()` 循环 + `TextDecoder`，把新文本拼进 buffer 后调 `parseSSE`，逐事件回调。

- [ ] **Step 4: 实现 chatStore 与合帧**

增量写入一个可变 buffer 对象，`requestAnimationFrame` 合帧（`dirty` 标记，无变化不重渲染）。`done` 时把 buffer 落入消息数组并 `streaming=false`。`abort` 时保留内容并标记 `已停止`。

- [ ] **Step 5: 实现页面组件**

`MessageList`：用户消息右对齐气泡；助手消息左侧，依次渲染 `ThinkingBlock`（Task 7 完整化，本 task 先渲染普通灰字块）+ `Markdown` + 来源占位。`Composer`：textarea 自增高、Enter 发送 Shift+Enter 换行、生成中显示"停止"。

`Markdown.tsx`：`react-markdown` + `remark-gfm` + `rehype-highlight`，**不启用 `rehype-raw`**；代码块加复制按钮；流式时传 `isStreaming` 用于跳过未闭合围栏的复杂处理。

- [ ] **Step 6: 跑测试确认通过** + 手工验收：提问后逐字出现、代码块高亮、点停止能中断。

- [ ] **Step 7: 提交并开 PR**

```bash
git commit -m "feat(前端): SSE 解析、流式渲染与 Markdown"
git push -u origin feature/sse-chat
gh pr create --base dev --head feature/sse-chat --title "feat: SSE 流式对话与 Markdown 渲染"
```
PR 对应评分项：SSE 流式输出、Markdown 流式渲染（5 分）、所有功能正常（5 分）。

---

## Task 7：深度思考开关 + 折叠思考块（分支 `feature/thinking`）

**Files:**
- Modify: `backend/app/api/chat.py`（thinking 参数透传已在 Task 5 预留，本 task 补测试与校验）、`frontend/src/components/ThinkingBlock.tsx`、`chatStore.ts`、`Composer.tsx`
- Test: `backend/tests/test_chat_api.py`（新增）、`frontend/src/components/__tests__/ThinkingBlock.test.tsx`

**Interfaces:**
- Consumes: `reasoning` 事件
- Produces: `ThinkingBlock({ text, streaming, defaultOpen })`；思考块在流式中展开、`done` 后折叠为"已深度思考（N 字）"。

- [ ] **Step 1: 建分支** `git checkout dev && git pull && git checkout -b feature/thinking`

- [ ] **Step 2: 后端测试**：`test_thinking_enabled_sends_thinking_type_enabled` 断言上游 payload 含 `{"thinking":{"type":"enabled"}}`；`test_thinking_disabled_sends_disabled`。

- [ ] **Step 3: 跑测试**（先失败后通过，实现只需确保 chat.py 按 §7.3 映射）。

- [ ] **Step 4: 前端测试** `ThinkingBlock.test.tsx`：`test_streaming_shows_text_expanded`；`test_done_collapses_and_shows_char_count`；`test_click_toggles`。

- [ ] **Step 5: 实现 ThinkingBlock** 与 Composer 的"深度思考"开关（本地 state，切换仅影响下一轮；生成中置灰）。

- [ ] **Step 6: 手工验收**：开思考问"9.11 和 9.9 哪个大"，看到思考内容流式出现、正文独立。

- [ ] **Step 7: 提交 + PR**（`--base dev`）。

---

## Task 8：联网搜索开关 + 搜索状态 + 来源卡片（分支 `feature/websearch`）

**Files:**
- Modify: `backend/app/api/chat.py`（tools 透传、sources 落库）、`frontend/src/components/SearchPanel.tsx`、`chatStore.ts`、`Composer.tsx`、`MessageList.tsx`
- Test: `backend/tests/test_chat_api.py`（新增）、`frontend/src/components/__tests__/SearchPanel.test.tsx`

**Interfaces:**
- Consumes: `search` / `sources` 事件
- Produces: `SearchPanel({status, queries, sources})`；Composer 的"联网搜索"开关。

- [ ] **Step 1: 建分支** `git checkout dev && git pull && git checkout -b feature/websearch`

- [ ] **Step 2: 后端测试**：
- `test_web_search_adds_tools`：payload 含两个工具，且不含 reasoning 的 tools 关闭路径反例。
- `test_sources_persisted_on_assistant_message`。
- `test_history_includes_reasoning_when_tools_enabled`（若 Task 5 已写，则此 task 只加集成层测试，不重复）。

- [ ] **Step 3: 前端测试**：`test_started_shows_pulsing_text`；`test_completed_shows_queries`；`test_sources_render_links_with_noopener`（断言 `rel="noopener noreferrer"` 与 `target="_blank"`）。

- [ ] **Step 4: 实现** SearchPanel（状态条 + 查询词 + 卡片网格）与历史消息回看时的渲染。

- [ ] **Step 5: 手工验收**：开联网问"DeepSeek V4 最新发布的模型"，看到"正在联网搜索"、查询词、来源卡片。

- [ ] **Step 6: 提交 + PR**（对应评分项：联网搜索 10 分）。

---

## Task 9：会话管理（分支 `feature/sessions`）

**Files:**
- Modify: `backend/app/api/conversations.py`（补全 CRUD）、`frontend/src/components/Sidebar.tsx`、`conversationStore.ts`、`Chat.tsx`
- Test: `backend/tests/test_conversations.py`、`frontend/src/components/__tests__/Sidebar.test.tsx`

**Interfaces:**
- Produces: `GET/POST/PATCH/DELETE /api/conversations`（§7.2）；`Sidebar({conversations, activeId, onSelect, onCreate, onRename, onDelete})`。

- [ ] **Step 1: 建分支** `git checkout dev && git pull && git checkout -b feature/sessions`

- [ ] **Step 2: 后端测试**：
- `test_list_only_returns_own_conversations`（A 用户看不到 B 的）。
- `test_create_returns_default_title_新对话`。
- `test_rename_trims_and_rejects_blank_400`。
- `test_rename_rejects_over_100_chars_422`。
- `test_delete_removes_messages_cascade`。
- `test_delete_other_users_conversation_404`。

- [ ] **Step 3: 跑测试失败 → 实现 → 通过。**

- [ ] **Step 4: 前端测试**：
- `test_create_optimistically_prepends_item`。
- `test_delete_removes_item_and_rolls_back_on_error`。
- `test_rename_updates_title_in_place`。

- [ ] **Step 5: 实现 Sidebar**：列表按 `updated_at` 倒序、`⋯` 菜单、inline 重命名（Enter 保存 Esc 取消）、删除二次确认。

- [ ] **Step 6: 手工验收**：新建/重命名/删除/刷新后列表与标题保持。

- [ ] **Step 7: 提交 + PR**（对应评分项：会话管理 5 分）。

---

## Task 10：模型切换（分支 `feature/model-switch`）

**Files:**
- Modify: `backend/app/api/chat.py`（白名单，Task 5 已预留）、`frontend/src/components/Composer.tsx`（下拉）、`chatStore.ts`
- Test: `backend/tests/test_chat_api.py`（新增）、`frontend/src/components/__tests__/Composer.test.tsx`

**Interfaces:**
- Produces: `ModelPicker({ value, onChange, disabled })`；值域 `"deepseek-flash" | "deepseek-v4-pro"`。

- [ ] **Step 1: 建分支** `git checkout dev && git pull && git checkout -b feature/model-switch`

- [ ] **Step 2: 后端测试**：`test_default_model_is_flash`（不传 model 时 payload 为 flash）；`test_model_passed_through`；`test_invalid_model_422`（若已存在则只补集成断言）。

- [ ] **Step 3: 前端测试**：`test_picker_switches_value`；`test_picker_disabled_while_streaming`。

- [ ] **Step 4: 实现下拉**（`DeepSeek Flash` 副标题"更快"、`DeepSeek V4 Pro` 副标题"更强"），切换只影响下一轮；`send` 时带上当前值。

- [ ] **Step 5: 手工验收**：两个模型分别提问，后端日志/上游响应头确认 `model` 不同。

- [ ] **Step 6: 提交 + PR**（对应评分项：模型切换 5 分）。

---

## Task 11：Docker 容器化（分支 `feature/docker`）

**Files:**
- Create: `backend/Dockerfile`、`backend/entrypoint.sh`、`frontend/Dockerfile`、`frontend/nginx.conf`、`docker-compose.yml`、`backend/.dockerignore`、`frontend/.dockerignore`
- Modify: `README.md`（启动步骤）

**Interfaces:**
- Consumes: 前 10 个 task 的产物
- Produces: `docker compose up --build` 三容器健康。

- [ ] **Step 1: 建分支** `git checkout dev && git pull && git checkout -b feature/docker`

- [ ] **Step 2: 写后端 Dockerfile**

`python:3.13-slim`；先 `COPY pyproject.toml` 再 `pip install --no-cache-dir .`（利用层缓存）；`COPY . .`；建 `appuser` 并 `USER appuser`；`ENTRYPOINT ["/app/entrypoint.sh"]`。`entrypoint.sh`：等待 db（重试 `alembic upgrade head`）→ `exec uvicorn app.main:app --host 0.0.0.0 --port 8000`。

- [ ] **Step 3: 写前端 Dockerfile**

阶段一 `node:24-alpine`：`npm ci` → `npm run build`。阶段二 `nginx:alpine`：只拷 `dist` 与 `nginx.conf`。

- [ ] **Step 4: 写 nginx.conf**

`location /api/ { proxy_pass http://backend:8000; proxy_http_version 1.1; proxy_set_header Connection ""; proxy_buffering off; proxy_read_timeout 300s; proxy_cache off; }`、`location / { try_files $uri /index.html; }`、静态资源 `expires 7d`。

- [ ] **Step 5: 写 docker-compose.yml**

三服务 `db`（`mysql:8.4`，`command: --character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci`，volume，`healthcheck: mysqladmin ping`）、`backend`（`depends_on: db: service_healthy`，`env_file: .env`）、`frontend`（`ports: "${FRONTEND_PORT:-8080}:80"`，依赖 backend）。

- [ ] **Step 6: 起容器验收**

```bash
cp .env.example .env   # 填入真实 DEEPSEEK_API_KEY
docker compose up --build -d && docker compose ps
```
Expected: 三服务均 healthy/running；`curl -s localhost:8080/api/health` 返回 `{"status":"ok"}`。

- [ ] **Step 7: 提交 + PR**（对应评分项：Docker 5 分 + 两个 Dockerfile 5 分 + compose 5 分）。

---

## Task 12：端到端验收与收尾（分支 `feature/docker` 之后，`dev → main`）

- [ ] **Step 1: 逐条跑 spec §13 的验收脚本**，每步截图存 `docs/验收截图/`。

- [ ] **Step 2: 验证 SSE 不被 nginx 缓冲**（**Review Focus 5**）：经 `localhost:8080` 提问，用浏览器网络面板确认事件到达是连续增量的，不是一次性。若不连续，回到 Task 11 Step 4 修 nginx 配置。

- [ ] **Step 3: 复核远程 main 保护仍生效**（用 API 读，不实际推 main）

```bash
gh api repos/Lcsong-hash/text1-claude-code/rulesets/30280037 \
  --jq '{name,enforcement,conditions:.conditions.ref_name.include,rules:[.rules[].type]}'
```
预期：`conditions` 含 `refs/heads/main`，`rules` 含 `deletion`/`non_fast_forward`/`pull_request`。

- [ ] **Step 4: 同步 dev 并开最终 PR**

```bash
git checkout dev && git pull origin dev
gh pr create --base main --head dev --title "release: DeepSeek 聊天页面 v1" --body "<验收清单 + 截图链接 + 评分项对照表>"
```
用户确认后 `gh pr merge <n> --merge --delete-branch=false`（保留 dev）。

- [ ] **Step 5: 交付物核对**：README（启动步骤、评分项对照、架构图）、`docs/gitflow.md`、设计文档、本计划、7 个 PR 链接。

---

## 自检结果

- **Spec 覆盖**：§7.1→Task 2/3；§7.2→Task 9；§7.3→Task 5/7/8/10；§6 事件→Task 4/6；§8.4→Task 6；§10→Task 0 与每个 task 的 PR 步骤；§11→Task 11；§13→Task 12。无缺口。
- **Review Focus**：5 条均已指派测试 task（1→Task5，2→Task4/6，3→Task2，4→Task5，5→Task11/12）。
- **类型一致**：`normalize_chunk`、`stream_chat`、`build_history`、`get_owned_conversation`、`parseSSE`、`useChatStore.send` 在各 task 的 Interfaces 中名称与签名一致。
- **比例**：计划以签名与测试断言为主，未转录实现体。
