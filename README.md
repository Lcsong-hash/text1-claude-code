# DeepSeek 聊天页面

一套可演示的 DeepSeek 聊天页面：React 前端 + FastAPI 后端 + MySQL，支持 SSE 流式对话、深度思考、联网搜索、模型切换、会话管理与 Markdown 流式渲染。

## 文档

| 文档 | 路径 |
|---|---|
| 设计文档（规格） | [`docs/superpowers/specs/2026-12-23-deepseek-chat-design.md`](docs/superpowers/specs/2026-12-23-deepseek-chat-design.md) |
| 实施计划 | [`docs/superpowers/plans/2026-12-23-deepseek-chat-implementation.md`](docs/superpowers/plans/2026-12-23-deepseek-chat-implementation.md) |
| 分支规范 | [`docs/gitflow.md`](docs/gitflow.md) |

## 快速开始

> 依赖：Docker + Docker Compose。

```bash
cp .env.example .env
# 编辑 .env，填入真实的 DEEPSEEK_API_KEY
docker compose up --build
```

打开 `http://localhost:8080`。

首次启动需 1–2 分钟（数据库初始化 + 迁移）。验证：

```bash
curl -s localhost:8080/api/health   # 期望 {"status":"ok"}
docker compose ps                   # 三容器均为 running
```

### 缺少 API Key 时

后端在启动阶段就会校验 `DEEPSEEK_API_KEY`，缺失时**直接报错退出**，不会出现"容器起来了但一问就失败"的情况。

## 技术栈

- 前端：React 19 + TypeScript + Vite + Tailwind + zustand + react-markdown
- 后端：FastAPI + SQLAlchemy 2.0 (async) + Alembic + httpx + bcrypt + PyJWT
- 数据库：MySQL 8.4
- 部署：Docker Compose（mysql / backend / frontend 三容器，nginx 反代 `/api`）

## 架构要点

- 后端消费 DeepSeek 的上游 SSE 流，**归一化**成项目自有事件（`meta` / `reasoning` / `content` / `search` / `sources` / `done` / `error`），前端只认这套协议。
- 鉴权用 httpOnly Cookie + JWT，密钥只在后端。
- 会话与消息按 `user_id` 隔离，历史由后端从数据库重建。
- 联网搜索走 DeepSeek 官方 `deepseek_web_search` 工具，不接第三方搜索 API。

## 分支规范

`main` 受保护，只接受 PR。详见 [`docs/gitflow.md`](docs/gitflow.md)。
