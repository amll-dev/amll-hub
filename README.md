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

## SEO

公开页面（首页词库搜索、音乐获取 `/ncm`、排行榜 `/ranking`（歌词播放榜 + 无歌词榜）、每日推荐 `/daily`、歌词详情 `/lyric/:filename` 与历史版本、文档 `/docs/:slug`、插件 `/plugins/:key`、用户主页 `/user/:name`、投稿广场及详情、歌词请愿 / 占位详情）同时做了两层 SEO：

- **前端**：`src/lib/seo.ts` 统一管理标题、description、canonical、OG / Twitter、robots 与 JSON-LD；路由默认配置在 `useRouteSeo`，内容页数据就绪后用 `useSeo` 覆写更具体的标题/描述/结构化数据。
- **后端**：`SeoService` + `SEOHandler` 给 Nginx 反代过来的页面请求直接返回注入了每页 meta、JSON-LD 与无脚本可读正文的 `index.html`（百度 / Bing 这类弱 JS 爬虫也能抓到内容与内链）；私有页面输出 `noindex,follow`；不存在的歌词/文档返回 404 状态。
- `/sitemap.xml`、`/robots.txt` 由 Go 动态生成（歌词、文档、插件、公开投稿、请愿、占位都会进 sitemap），`<key>.txt` 可作 IndexNow 校验文件。
- **平台歌词搜索不参与收录**：`/lyrics-search`（平台歌词搜索）与 `/online-lyric/:platform/:songId`（在线歌词查看）仍保留为站内工具页、正常可用，但页面输出 `noindex,follow` 且不进入 sitemap；搜索结果只收录词库内歌词。

### 环境变量（生产环境）

| 变量 | 说明 | 生产值 |
|------|------|------|
| `SITE_URL` | 站点主域名（canonical / og:url / sitemap / 邮件链接都用它） | `https://amllhub.bikonoo.com` |
| `VITE_SITE_URL` | 前端构建时的站点主域名（已写入 `frontend/.env.production`） | `https://amllhub.bikonoo.com` |
| `VITE_API_BASE` | 前端请求的 API 公网地址（已写入 `frontend/.env.production`） | `https://api.amllhub.bikonoo.com` |
| `CORS_ALLOWED_ORIGINS` | 放行两个前端域名的跨域请求 | `https://amllhub.bikonoo.com,https://hub.amll.dev` |
| `SEO_ENABLED` | 是否启用服务端注入 / sitemap / robots，默认 `true` | `true` |
| `SEO_STATIC_DIR` | 前端构建产物目录，Go 读取其中的 `index.html` | `/opt/1panel/www/sites/beta.amllhub/index` |
| `SEO_GOOGLE_VERIFICATION` | Google Search Console 的 HTML 标签验证 token（不配则不输出） | 站长平台获取 |
| `SEO_BING_VERIFICATION` | Bing Webmaster Tools 的 `msvalidate.01` 验证值 | 站长平台获取 |
| `SEO_BAIDU_VERIFICATION` | 百度搜索资源平台的 `baidu-site-verification` 验证值 | 站长平台获取 |
| `SEO_INDEXNOW_KEY` | IndexNow 密钥（配置后自动提供 `/<key>.txt`） | 随机 8-128 位字母数字 |

### 线上部署（1Panel，当前环境）

- 前端站点根目录：`/opt/1panel/www/sites/beta.amllhub/index`（放 `frontend/dist` 内容）
- 后端运行目录：`/opt/1panel/www/sites/api.amllhub/index`（Go 进程与前端同机，能直接读上面的 dist）
- API 域名：`https://api.amllhub.bikonoo.com` → Go 进程
- 域名：`amllhub.bikonoo.com` 是主域（canonical / sitemap / og:url），`hub.amll.dev` 并行访问但页面 canonical 仍指向主域，不会分散权重

步骤：

1. 构建前端：`cd frontend && pnpm install && pnpm build`（会自动读取 `.env.production` 里的主域与 API 地址），把 `frontend/dist/` 内容放到 `/opt/1panel/www/sites/beta.amllhub/index`。
2. 后端 `.env` 增加/修改 `SITE_URL=https://amllhub.bikonoo.com`、`SEO_STATIC_DIR=/opt/1panel/www/sites/beta.amllhub/index`、`CORS_ALLOWED_ORIGINS=https://amllhub.bikonoo.com,https://hub.amll.dev`，重启 Go 进程；启动日志会打印 `seo: page injection enabled, site=..., static_dir=...`，若读不到 `index.html` 会告警。
3. 1Panel 前端站点配置（两个域名如分属两个站点，则两个站点配置都加这套 location，root 都指向 `beta.amllhub/index`）：按 [`deploy/nginx-seo.conf.example`](deploy/nginx-seo.conf.example) 替换原来的 `location /` 为反代 `http://127.0.0.1:8080`，保留 `/assets/`、`/wasm/`、图片字体等静态资源由 Nginx 本地返回；`/sitemap.xml`、`/robots.txt` 也反代给 Go。API 站点配置不动，仍反代到同一个 Go 进程。
4. 验证：

```bash
curl -sI https://amllhub.bikonoo.com/ | head -5
curl -s https://amllhub.bikonoo.com/ | grep -o '<title>[^<]*</title>\|<link rel="canonical"[^>]*>'
curl -s https://hub.amll.dev/ | grep -o '<link rel="canonical"[^>]*>'   # 也应指向 amllhub.bikonoo.com
curl -s https://amllhub.bikonoo.com/sitemap.xml | head -5
curl -s https://amllhub.bikonoo.com/robots.txt
```

> 若后端以后改成 Docker 运行，把 `frontend/dist` 只读挂载进容器（如 `/app/dist`）并把 `SEO_STATIC_DIR` 设为 `/app/dist` 即可。

### 站长平台验证与提交

1. 生成/部署后先访问 `https://amllhub.bikonoo.com/sitemap.xml`、`/robots.txt` 确认可访问。
2. Google Search Console：选 HTML 标记验证，把 token 填到 `SEO_GOOGLE_VERIFICATION` 后重启；或把验证 HTML 文件放到 `/opt/1panel/www/sites/beta.amllhub/index`（Nginx 已配置本地返回）。
3. Bing Webmaster Tools：把 `msvalidate.01` 填到 `SEO_BING_VERIFICATION`，或放置 `BingSiteAuth.xml` 到 `/opt/1panel/www/sites/beta.amllhub/index`。
4. 百度搜索资源平台：把 `baidu-site-verification` 填到 `SEO_BAIDU_VERIFICATION`，或放置 `baidu_verify_*.html` 到 `/opt/1panel/www/sites/beta.amllhub/index`。
5. 在各平台提交 `https://amllhub.bikonoo.com/sitemap.xml`（不要在 `hub.amll.dev` 下重复提交站点，两个域名 canonical 已统一到主域）。

需要主动推送（百度普通收录 API / IndexNow）时，配置对应 token 后执行：

```bash
SITE_URL=https://amllhub.bikonoo.com BAIDU_PUSH_TOKEN=xxx INDEXNOW_KEY=yyy \
  go run ./cmd/seopush
```

## 鸣谢

-   [xiaowumin-mark/AMLX-MUSIC-API](https://github.com/xiaowumin-mark/AMLX-MUSIC-API)
-   [cybaka520/AMLLHub-Music-API](https://github.com/cybaka520/AMLLHub-Music-API)
-   还有许多被 AMLLHub 使用的框架和库，非常感谢！
