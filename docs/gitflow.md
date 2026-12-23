# Gitflow 规范

本项目的 gitflow 是评分项（10 + 10 + 5 分），因此规则被**双重强制**：本地 git hook + GitHub 远程保护。

## 分支模型

| 分支 | 用途 | 谁可以写 |
|---|---|---|
| `main` | 发布分支，只接受 PR 合并 | 任何人都不可以直推；只能由 PR 合并 |
| `dev` | 集成分支 | 只接受来自 `feature/*` 的 PR 合并 |
| `feature/*` | 单个任务 | 该任务的开发者 |

## 规则

1. **`main` 禁止直接提交、推送、修改、删除。** 本地 `.githooks/pre-push` 拦截，远程 ruleset 亦拦截。
2. **所有 task 从 `dev` 拉出 `feature/xxx` 分支。** 完成后开 PR 合回 `dev`。
3. **`dev` 不接受直推。** 所有变更都经 feature PR 进入。
4. **feature → dev 用 squash merge**（一条功能一条提交，dev 历史清晰）。
5. **dev → main 用 merge commit**（保留每个功能的独立提交，便于评审追溯）。
6. 每个 task 开始前必须确认当前分支：

```bash
git branch --show-current   # 应为 feature/xxx
```

## bootstrap 例外（仅限仓库初始化）

仓库创建时 `main` 尚无任何提交，无法从 `dev` 起步。因此初始化阶段有两处例外：

1. 用 **GitHub Contents API** 在远程 `main` 上建一个 README（不经过本地 git）。
2. 骨架文件直接 push 到 `dev`（尚无 feature 分支可用的阶段）。

从 **`feature/auth` 开始，一律走 feature 分支 + PR**，`dev` 不再接受直推。

```bash
gh api -X PUT repos/Lcsong-hash/text1-claude-code/contents/README.md --input payload.json
```

## 本地 hook 启用

```bash
git config core.hooksPath .githooks
chmod +x .githooks/pre-push
```

验证（预期被拒绝）：

```bash
git push origin dev:main
# 应输出：✗ 拒绝推送：main 分支受保护。
```

## 远程保护

规则集（ruleset）`保护 main`，包含三条规则：

- `deletion` —— 禁止删除 main
- `non_fast_forward` —— 禁止强推
- `pull_request` —— 必须走 PR

创建/验证命令：

```bash
gh api repos/Lcsong-hash/text1-claude-code/rulesets --jq '.[].name'
gh api repos/Lcsong-hash/text1-claude-code/rulesets/<id> --jq '.rules[].type'
```

## 每个任务的完整流程

```bash
# 1. 从最新 dev 起步
git checkout dev && git pull origin dev
git checkout -b feature/<name>

# 2. 开发、测试、提交
git add ...
git commit -m "<类型>(<范围>): <中文描述>"

# 3. 推送 feature 分支
git push -u origin feature/<name>

# 4. 开 PR 到 dev
gh pr create --base dev --head feature/<name> --title "..." --body "..."

# 5. 合并（squash）
gh pr merge --squash

# 6. 回到 dev 同步
git checkout dev && git pull origin dev
```

## 任务与分支对照

| 分支 | 交付 | 评分项 |
|---|---|---|
| `feature/auth` | 注册/登录/登出、前端登录页 | 登录、注册（10） |
| `feature/sse-chat` | SSE 流式、Markdown 渲染 | SSE 输出、Markdown（5）、无 bug（5） |
| `feature/thinking` | 深度思考开关与折叠思考块 | 深度思考（10） |
| `feature/websearch` | 联网搜索与来源卡片 | 联网搜索（10） |
| `feature/sessions` | 会话列表/新建/重命名/删除 | 会话管理（5） |
| `feature/model-switch` | Flash / V4 Pro 切换 | 模型切换（5） |
| `feature/docker` | 两个 Dockerfile + nginx + compose | 容器化（5+5+5） |
| `dev → main` | 收尾 PR | 推送 dev 并发 PR（10） |
