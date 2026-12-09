# Chat2Flow 架构

浏览器从 Nginx 加载 React SPA。同源 API 在 Spring Security 中完成会话、CSRF、路由和资源授权。Java 管理 MySQL 事务和任务状态，KESearch 执行文档算法并持久化计算记录。正式环境以 Compose 服务名发现内部依赖。可编辑图中的虚线表示指标抓取。[架构图](architecture.drawio) · [正式部署](../compose.production.yaml)

```mermaid
flowchart LR
  UI[React 浏览器] --> W[Nginx]
  W -->|/api| J[Spring Boot]
  J -->|业务数据和 Outbox| M[(MySQL)]
  J -->|公共分类及馆藏首页| R[(Redis)]
  J <-->|命令和结果| Q[RabbitMQ]
  Q <-->|持久交接| P[KESearch]
  J -->|带 worker token 的短时请求| P
  J -->|有权访问的文件| F[(共享工作区)]
  P -->|快照和执行日志| F
  J -->|可选| I[PageIndex]
  G[Grafana] --> T[Prometheus]
  T -.-> J
  T -.-> P
  T -.-> Q
```

## Java 模块

| 包 | 所有权和调用边界 |
|---|---|
| `account` | 注册、凭证、认证提供者和当前账号。 |
| `catalog` | 题录、分类、搜索、公共 DTO、SQL 导入和两项公共缓存。提交后切换缓存代际。保留馆藏指纹、下架清理及旧访问接口。 |
| `document` | 共享工作区、版本识别、原件、任务资源所有者、下架判定和登记服务。 |
| `reading` | 阅读记录、笔记、参考文献、图表与 PageIndex 证据。引用文件在事务外准备，发布事务内重新核对输入。 |
| `chat` | 会话、轮次、图片、引用、历史游标、租约和条件完成。各账号按文档隔离。 |
| `workbench` | 用户清单、附件、候选分类方案、用户选择及独立整理 worker。 |
| `processing` | 上传编排、授权后的内部文档读取、RabbitMQ 命令和结果、超时与待投递恢复。 |
| `config`、`common` | Spring Security、请求来源、审计、健康检查、索引升级和有限范围的 JSON 错误约定。 |

Mapper 留在拥有业务数据的模块。包依赖测试覆盖模块环路、跨模块 Mapper、根包启动类和基础边界。MyBatis 继续使用注解 SQL。原有数据表沿用原名。新增任务记录和投递记录，以及经 EXPLAIN / ANALYZE 验证的索引。[后端源码](../backend/src/main/java/org/javacam) · [边界测试](../backend/src/test/java/org/javacam/ModuleBoundariesTest.java)

## 计算、版本和消息

生产的解析、导图、演进及中文摘要由 Java 在业务事务中登记任务。RabbitMQ 发布确认后标记投递成功。Python 先提交卷上的 SQLite inbox 再确认 Rabbit 消息。每类计算有独立执行槽，结果事件进入本地持久 outbox。Java 对返回的文档、版本、attempt、状态和产物进行复核。模型调用共用每进程并发限制。单 Java 实例和单个 Python 工作区所有者是当前部署配置。聊天、个人工作台继续使用各自已有的业务租约。短时翻译、图表、页问答和原件读取保留原 REST 契约。[消息状态、重试和恢复](task-protocol.md) · [机器契约](../contracts/document-task-v1.schema.json)

上传流同时计算 SHA-256，文件与计算结果关联到同一文档版本。旧卷上的原件首次使用时核验。在支持 Unix 文件身份与 ctime 的文件系统上复用已验证的摘要，替换或修改文件会使缓存失效。Python 通过 FastAPI 和应用级路由直接调用固定上游计算与存储逻辑。公共引用更新时维护索引，普通状态查询复用已有快照。密钥留在提供商调用方。[Python 计算服务](../services/kesearch) · [文档与 SQL 实验](experiments/backend.md)

## 浏览器

生产只生成一个 HTML。React 管理进入、离开、登录、URL、视图和请求生命周期，按需加载知识地图、阅读器和旧专题树。同一篇的视图共享 PDF 实例，切换文档或退出阅读器后释放。聊天初次获取最近一页，轮询当前状态，终态按游标合并新消息。联调 fixture 继续在 Vite 中运行。浏览器、Java 与 Python 对私有数据分别执行会话清理、资源授权和内部凭证检查。[前端实现和实测](experiments/frontend.md)

## 阅读笔记

[阅读器笔记模块](../frontend/src/reading/notes)使用 EmbedPDF 的页面坐标记录文字选区和矩形区域，缩放或调整分栏时重新计算屏幕位置。Tiptap 编辑器把摘录作为带有稳定块 ID 的正文节点。仅高亮的选区单独记录。区域图片由对应版本的原始 PDF 按需渲染，备份时需要同时保留 MySQL 和阅读工作区中的原文。[使用与导出指南](../README.md#pdf-阅读与双链笔记)

[NotebookController](../backend/src/main/java/org/javacam/reading/NotebookController.java) 使用当前登录账号，复用文档访问控制和阅读记录的版本校验。[NotebookMapper](../backend/src/main/java/org/javacam/reading/NotebookMapper.java) 读写 MySQL 的 `reading_notebook` 表。启动时通过[账号表初始化脚本](../backend/src/main/resources/schema-users.sql)建表。主键由账号、阅读任务 ID 和原文 SHA-256 组成，正文 JSON、标题、出站链接、修订号与更新时间一起保存。

| 请求 | 行为 |
| --- | --- |
| `GET /api/reading-records/notebooks` | 返回当前账号按更新时间倒序排列的笔记索引，供个人中心、双链补全及反向引用查询使用。 |
| `GET /api/reading-records/{job}/notebook` | 返回当前 PDF 版本、修订号与正文。首次读取的修订号为 0，正文为空。 |
| `POST /api/reading-records/{job}/notebook` | 使用会话和 CSRF 令牌，提交文档版本、预期修订号、标题、链接及正文。首次写入创建记录，之后按修订号更新。文档版本或修订号不匹配时返回 HTTP 409，防止覆盖另一窗口已保存的内容。 |

编辑器在停止输入约 450 毫秒后发起保存，同一窗口的写入依次完成。保存失败或离开时，浏览器会尝试在 `sessionStorage` 保留未提交草稿。仅当账号、任务、文档版本和修订号匹配时才恢复。标签页关闭后草稿可能丢失，应以「已保存」状态为准。

导入时，客户端限制单份 Markdown 为 16 MiB，ZIP 为 160 MiB，包内只读取一份不超过 16 MiB 的 Markdown。服务端另行限制序列化后的正文长度为 4,000,000 个 Java 字符单位。复验可参考[浏览器测试](../frontend/tests/reading-notes.spec.ts)和[会话与 MySQL 集成测试](../backend/src/test/java/org/javacam/catalog/SessionReadingTest.java)。

## 课程技术选型

Spring Boot、Security、MyBatis、MySQL、React、FastAPI、Docker Compose、REST、RabbitMQ、Redis、Prometheus 和 Grafana 均有运行路径。GitHub Actions 配置运行构建、离线测试和隔离集成验收。当前规模使用 Compose DNS 与 SQL 索引。Spring Cloud、Eureka、ZooKeeper、Kubernetes、Elasticsearch、Hadoop、Serverless、Ansible、JSON-RPC 和 SkyWalking 未引入。[CI 工作流](../.github/workflows/verify.yml)

## 入口和主要接口

| 入口 | 核心资源 |
|---|---|
| SPA | `/`、`/explore`、`/account`、`/workbenches/{id}`、`/reader/{jobId}`；保留 `/reader.html`、`?job=` 与题录书签参数。 |
| 账号、馆藏 | `/api/session`、注册/登录/登出、`/api/taxonomy`、`/api/surveys`、`/api/search`、主题题录及旧馆藏资源。 |
| 阅读、上传 | `/api/papers/read`、`/api/jobs`、每文档的 PDF、目录、导图、演进、图表、章节引用、翻译、摘要、任务、重试和提问；`/api/reading-history`、`/api/reading-records/{job}`、`/api/references`。 |
| 对话 | `/api/jobs/{job}/chats`、会话详情、`/{id}/status`、`/{id}/messages` 游标、附件以及幂等提交。 |
| 个人工作台 | `/api/personal-workbenches` 下的清单导入、附件、方案和目录确认。 |
| 运行管理 | 公共 `/api/status`，内部 worker 计算/文件路由、Actuator 就绪和指标、KESearch 与 RabbitMQ 抓取端口。 |
