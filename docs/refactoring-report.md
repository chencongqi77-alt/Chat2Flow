# 全量改造与验收记录

本次改造以 `main` 的 `30237734e0925533b8e8106096dac340cfe434d3` 为基线，与规划书一致。本报告记录推送前完成的本机验收。测试使用独立的数据库、Compose 项目、端口和工作区。

## 变更与清理依据

| 范围 | 改造前 | 改造后和依据 |
|---|---|---|
| Java | `org.javacam` 根包 49 个生产源文件，多个职责共用服务/Mapper | 根包只留 Application。账号、馆藏、文档、阅读、对话、工作台、处理、配置和共享错误分别归包。包级依赖无环，Mapper 由所属模块使用。文件身份和权限测试覆盖旧卷和新上传。 |
| 上传与阅读 | 后端 Controller 同时接收上传、代理读取、同步任务。引用准备持有发布事务。 | 独立上传 Controller、原件存储、JobRegistry、来源验证和内部 HTTP 客户端。引用在事务外准备、事务内两次复核。保留兼容 URI 与访问控制。 |
| 聊天 | 待回复时读取所有轮次和附件 | 状态和游标分页有独立 SQL。保留旧完整详情、幂等请求 ID、图片所有者、文档版本及有租约的条件完成。 |
| Python | FastAPI 启动第二个本机 HTTP server；常规 read_job 扫描全部公共任务 | `job_resources.py` 复用业务 Store 和文件响应，生产启动链移除环回服务、代理客户端及监听线程。保留固定上游和原有锁。按已发布公共文献维护索引。 |
| 调度与缓存 | 开发模式本地解析，以及对话/工作台各自的任务状态 | 生产接入 RabbitMQ 四种计算命令，MySQL 事务 Outbox、持久确认、SQLite inbox/result outbox、版本快照和有界重试。开发模式显式 local。Redis 用于两项公共读取，可失效和回源。 |
| React | 三个 HTML、多个启动模块，读本壳混合 DOM 搬移和 React 挂载 | 生产只生成 index.html。知识地图、阅读器和旧专题树懒加载。阅读器保留当前 PDF，退出释放。旧 reader.html 由服务器回落到 SPA。原联调页和组件迁到开发 fixture，原访问和渲染测试改指该路径。会话、附件、图谱和上游样式保留。 |
| 运维 | Java/Vite 在宿主运行，Compose 提供 MySQL 和 Python | 保留开发入口；增加 JDK 21/Node 分阶段构建、Nginx、持久化 Rabbit/Redis、监控 profile、冷备恢复、CI 与独立验收脚本。 |

根包移动同步调整了扫描、测试包和资源；React 替换旧入口及 `frontend/upstream/reader.js` 私有壳时迁移实际调用方和联调用例。馆藏启动指纹去重、旧题录剔除、既有数据库结构与上游许可均保留。没有通过删除馆藏、可选 PageIndex 或测试来缩减代码。基线非二进制统计按生产/测试/脚本/配置/文档/复用资源拆分。[统计口径](experiments/source-baseline.json) · [架构和接口](architecture.md) · [任务状态机](task-protocol.md)

### 重构前后目录

源码入口和运行配置可按以下路径比对。

```text
基线                                      本次交付
backend/.../org/javacam/*.java         →  backend/.../org/javacam/Application.java
                                          ├─ account、catalog、document、reading
                                          ├─ chat、workbench、processing
                                          └─ config、common
frontend/{index,reader,integration}.html → frontend/index.html + src/{entry,Application}.tsx
                                          frontend/fixtures/integration.html（开发联调）
services/kesearch/app.py 的内部 HTTP 入口 → services/kesearch/job_resources.py
                                          services/kesearch/processing/{worker,inbox,pipelines,protocol}.py
compose.yaml、scripts/dev.sh            →  保留开发入口；compose.production.yaml、deploy/monitoring/
                                          contracts/、scripts/prod.sh、.github/workflows/verify.yml
```

## 验收

| 范围 | 实际结果 |
|---|---|
| Java | 隔离 MySQL、Redis 与公共 GitHub 导入组 40 项，39 通过、0 失败、1 跳过。该组跳过的付费 FigureLiveTest 已单独选择公开读本的 fig-15 实跑通过。另检查匹配图表版本、SQL 持久化和重复请求的缓存读。 |
| Python | KESearch 200/200、PageIndex 2/2 在断网测试容器通过。既有馆藏导入脚本单测 3/3 通过。修复 PDF 标题换行与合字妨碍作者/年份核验的问题，保留原始引文。链接核查的定时器早于持久化截止时间触发时会重新安排，连续 10 次重启恢复验证通过。 |
| 浏览器 | 完整套件 74/74 通过、0 失败、0 跳过、0 重试。包含注册、深链接登录、跨标签登出、PDF 跳页、目录、导图、演进、笔记、工作台和聊天/附件。三份正式演示读本实际加载。单独的生产 Nginx 浏览器抽查中，三演示与聊天组 4/4 通过；另测 Nginx 旧深链和 PDF 生命周期。 |
| 真实文档与访问 | 独立的 21 页 RAG PDF 在 worker 停止时上传，恢复后完成。匿名访问 401、绕开 Java 的 worker 访问 403、其他账号的私有文档 404。PageIndex 返回物理页证据，停止 PageIndex 后仍可读取已缓存的同版本答案。 |
| 任务故障 | 真实暂停 RabbitMQ、强制终止 Java，在 175 页解析实际领取后终止 worker，均恢复。重复命令、迟到 running、无效命令死信、结果快照核验和 6 条真实跨语言消息通过。测过已登记公共原件但 Java 事务尚未提交的旧书签恢复。 |
| 缓存 | 热读取真实命中，回滚保留缓存、提交切换代际。停止 Redis 后数据和未登录访问控制正确。 |
| 部署、升级与恢复 | 正式九个容器真实就绪。三个 Prometheus 抓取目标正常，Grafana 通过 API 读取到 16 个已预置面板。独立环境从基线业务库升级，原账号可读取原 PDF 版本的私有笔记，另一个账号看不到。随后停机备份并恢复到新卷/项目，再次通过同一检查。 |
| 实际在线 | 三次翻译、一次带章节及引用的 AI 对话、一次已选图表解读及复用通过。MinerU 初次结果下载失败，恢复原批次后解析成功。仓库中仅保存状态、计数及时间。 |
| 数据 | 所有 1,192 份原件（3,485,218,976 B）逐文件验证清单；缺失、损坏、重复 ID、孤立 PDF 均为零。题录 1,194 条，含两个仅有来源页的条目。 |
| CI | 工作流在 push/PR/手动触发时运行轻量检出、锁定依赖、MySQL/Redis 测试、Playwright、生产堆栈故障与卷恢复。本次在本机执行对应步骤，未触发远端 GitHub Actions。 |

[Java 实测清单](experiments/backend-tests.json) · [Python 实测清单](experiments/python-tests.json) · [浏览器逐项清单](experiments/frontend-acceptance.json) · [上传、问答和隔离](experiments/upload-and-pageindex.json) · [正式服务与监控](experiments/production-smoke.json) · [任务故障验收](experiments/compose-faults.json) · [列表状态与归属](experiments/task-list.json) · [旧库升级与冷备恢复](experiments/upgrade-restore.json) · [历史样本重建](experiments/foundation-reading.json) · [PDF 审计](experiments/pdf-audit.json) · [性能及在线证据](performance-report.md)

## 未覆盖项、运行边界和回退

- 首轮 3 项因缺少历史读本跳过。使用同一份馆藏原件分别生成真实 MinerU 版面和离线分类图后，完整重跑均通过。两种计算产物的出处、覆盖范围及复现命令见[浏览器实验](experiments/frontend.md)。轻量 CI 默认只有三篇演示读本，额外历史样本的覆盖取决于输入是否齐备。
- 模型和 MinerU 记录属于少量真实抽查，未做生产流量或持续并发 SLA 测试。浏览器内存实验只测主线程 JS 堆；图表、消息和阅读记录均有各自的数据保留成本。稳态和冷态实验分开列于性能报告。
- 生产使用一个 Java 实例、一个持有 workspace 锁的 worker 和单节点持久 broker。进程中断有持久恢复；外部模型请求在收到回复前发生中断可能产生重复计费。历史 outbox、SQLite 记录及快照会占用磁盘，恢复时应保持数据库、消息卷、工作区和凭据匹配。
- 最初一轮 Playwright 仍使用仓库旧的 `data/dev/playwright` 作为测试产物目录，可能刷新其中先前的测试截图。后续运行已依据隔离的 `JAVACAM_RUNTIME_DIR` 保存结果。既有用户的原件、账号库和私有读本未用于故障注入。数据库导出及含凭据的原始日志未纳入交付。

复验从 `./scripts/test.sh --workers=3` 开始；生产路由与故障测试须指向独立项目。旧库验证可在基线上执行 `scripts/test-upgrade.py seed`，用该隔离库/卷启动候选后执行 `check`；冷备恢复后再执行相同检查。回滚时先排空任务，保存当前状态，然后在独立目标恢复升级前备份并运行基线版本。完整命令见[部署与恢复](deployment.md)。
