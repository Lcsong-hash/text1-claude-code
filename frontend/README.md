# DeepSeek 聊天前端

React 19 + TypeScript + Vite + Tailwind CSS v4 + zustand + React Router。

## 开发

```bash
npm install
npm run dev      # 默认 http://localhost:5173
```

开发期通过 Vite 的 `server.proxy` 把 `/api` 转发到 `http://127.0.0.1:8000`，前后端同源，因此后端**不开启 CORS**。启动前端前请先在仓库根目录跑起后端：

```bash
cd ../backend && ../.venv/Scripts/python.exe -m uvicorn app.main:app --reload
```

## 命令

| 命令 | 说明 |
|---|---|
| `npm run dev` | 启动开发服务器 |
| `npm run build` | 类型检查并打包到 `dist/` |
| `npm test` | 运行 vitest（jsdom 环境） |
| `npm run lint` | oxlint 静态检查 |

## 约定

- 会话 Cookie 为 `httpOnly`，前端读不到；所有请求统一走 `src/api/client.ts` 的 `api()`，它固定带上 `credentials: "include"`。
- 后端错误一律是 `{"detail": "<中文消息>"}`，`ApiError.detail` 直接展示给用户，不做二次翻译。
- 任意接口返回 401（`/api/auth/me`、`/api/auth/login` 除外）会清空本地用户并跳转 `/login`。
- 仅允许一个强调色，其余使用中性灰；文案、注释全部为中文。
