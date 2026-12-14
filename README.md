# AMLL Hub

新一代AMLL歌词站，与AMLL歌词生态协作

[AMLL TTML 歌词站](https://amlldb.bikonoo.com) 的重构版本

<img src="https://repository-images.githubusercontent.com/1224275025/803c8329-baee-4113-beae-9c6ee1e6b3f7" width="120" alt="AMLLHub">

## 本地开发

配置根目录 `.env`（参考 `.env.example`），安装 Docker Compose、Go、Rust、Node.js 与 pnpm 后，按下面步骤启动：

1. `docker compose up -d`：启动 PostgreSQL / Redis / MinIO / RabbitMQ / MeiliSearch。Casdoor 不在 compose 中，请按 `.env` 的 `CASDOOR_ENDPOINT` 连接到已有实例。
2. `cd backend && make migrate-up && make dev`：执行数据库迁移并通过 [air](https://github.com/air-verse/air) 启动 Go API（代码变更自动重新编译重启；未安装 air 时先执行 `go install github.com/air-verse/air@latest`）。也可用 `make run` 直接运行。
3. `cd worker && cargo run`：启动 Rust Worker。开发时可改用 `bacon run-long`（保存即重新编译并重启进程），静态检查用 `bacon` / `bacon clippy`；未安装 bacon 时先执行 `cargo install bacon --locked`。
4. `cd frontend && pnpm install && pnpm dev`：启动 Vite 开发服务器 <http://localhost:5173>。

Go API 与前端均支持热更新（后端由 air 监听）。基础设施用 `docker compose down` 停止（加 `-v` 会同时删除数据卷）。

## 架构

用户层 React 19 + Vite + TypeScript

API 层 Go (Gin) —— 歌词获取 / 搜索 / 批量查询 / 同步触发 / 状态查询 / 无歌词记录 / 在线搜索

Worker 层 Rust (Tokio) —— RabbitMQ 消费者 / 自动同步 / 索引更新

基础设施 PostgreSQL Redis MinIO RabbitMQ MeiliSearch

### 服务拆分

| 服务 | 技术栈 | 职责 |
|------|--------|------|
| **API** | Go + Gin + GORM | HTTP 接口：歌词获取（含 Range）、搜索、批量查询、同步触发、状态查询、无歌词记录 |
| **Worker** | Rust + Tokio + SeaORM | 后台同步：监听 RabbitMQ 队列，从 GitHub 拉取 TTML 索引，下载文件，入库并更新搜索索引；无歌词解析：网易云 API 分类（纯音乐/云盘/无歌词） |

### 数据流

1. **同步触发**：API 收到同步请求后，向 RabbitMQ 发送消息
2. **任务消费**：Worker 消费消息，获取 GitHub 最新 commit，对比本地状态
3. **差异计算**：解析 `raw-lyrics-index.jsonl`，计算新增/更新/删除的文件列表
4. **并发下载**：使用 semaphore 控制并发数，从 GitHub 下载 TTML 文件并上传到 MinIO
5. **数据入库**：解析 TTML 内容（提取歌词文本、字数、行数、拼音），写入 PostgreSQL
6. **搜索索引**：将歌曲元数据和拼音信息批量写入 MeiliSearch
7. **歌词获取**：API 根据平台 ID 查询 Redis 缓存或 PostgreSQL，返回 MinIO 中的 TTML 文件流
8. **无歌词记录**：歌词不存在时，API 异步记录到 PostgreSQL（Redis 去重），新记录通过 RabbitMQ 发送给 Worker 解析分类（纯音乐/云盘音乐/无歌词）；歌词补全时自动从排行榜删除；每周一清空无歌词记录，白名单永久保留

### 基础设施

| 组件 | 用途 |
|------|------|
| **PostgreSQL** | 关系型数据：歌曲、艺术家、专辑、平台映射、同步历史与进度 |
| **MinIO** | 对象存储：原始 TTML 文件（按 `raw-lyrics/{filename}` 路径存储） |
| **Redis** | 缓存：平台 ID → MinIO 路径映射；分布式锁：防止并发同步；无歌词去重与排行榜缓存 |
| **RabbitMQ** | 消息队列：解耦 API 与 Worker，支持死信队列（DLX/DLQ）；独立队列：无歌词解析任务 |
| **MeiliSearch** | 全文搜索：歌曲名、艺术家、专辑、歌词文本，支持拼音搜索 |

### 反向代理与客户端 IP

后端通过 `TRUSTED_PROXIES`（逗号分隔的 IP / CIDR）决定是否信任代理的 `X-Forwarded-For` / `X-Real-IP` 头：

- **留空（默认）**：不信任任何代理头，`ClientIP` 取直连地址，直连部署时最安全。
- **前面挂了 nginx / CDN / 网关时必须配置**成代理的出口 IP，否则所有请求的 `ClientIP` 都会变成代理的内网 IP，导致无歌词上报按 IP 去重、排行榜防刷、请求日志 `client_ip` 和全站限流全部失真。
- 只填写确实可信的代理地址；配得过宽会让客户端用伪造的转发头绕过 IP 维度限制。
- **留空时「异地登录」提醒不会生效**：拿不到真实公网 IP 就解析不出登录地点，登录提醒只剩设备维度（新设备）。需要异地提醒的部署必须配置 `TRUSTED_PROXIES`，启动日志会显式提示这一点。

完整环境变量清单与逐项说明见仓库根目录 `.env.example`。

### 手动触发同步（POST /api/v1/sync）

自动同步由进程内的 `SyncScheduler` 每 5 分钟执行一次；歌词仓库的 GitHub Action 走 HTTP 手动触发时需要带共享密钥：

```bash
curl -fsS -X POST https://<你的后端域名>/api/v1/sync \
  -H "X-Sync-Token: $SYNC_TRIGGER_TOKEN" \
  -H "X-Triggered-By: github_action" \
  -H "Content-Type: application/json" \
  -d '{}'
```

- 密钥取环境变量 `SYNC_TRIGGER_TOKEN`；未配置时回落到 `SERVICE_TOKEN`。两者都为空时该入口直接返回 403。
- 请求头固定为 `X-Sync-Token`；`X-Triggered-By` 只用于同步历史里的来源标记（`api` / `cron` / `github_action`，其它值按 `api` 记录）。
- 密钥不匹配时后端会打一条 Warn（带来源 IP，不记录密钥值），便于区分「没带」和「配错」。

## 鸣谢

-   [xiaowumin-mark/AMLX-MUSIC-API](https://github.com/xiaowumin-mark/AMLX-MUSIC-API)
-   [cybaka520/AMLLHub-Music-API](https://github.com/cybaka520/AMLLHub-Music-API)
-   还有许多被 AMLLHub 使用的框架和库，非常感谢！
