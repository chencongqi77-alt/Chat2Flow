# Chat2Flow 工程质量验收报告

后续工程化整改的部署命令、验证环境和结果见独立报告。[源码整合与生产部署验收](refactoring-report.md)


2026 年 12 月 10 日（上海）。本地分支 `review/final-quality-8c91cee`，审查基线 `8c91ceef58d80fdcb1769bdb45d6a9618f3e5cca`，执行验收的实现提交 `5215dca5a7a1eeae2ad57f63fc93bc2250dc222e`。依据仓库代码和用户提供的独立审查逐项修复。文档与脱敏证据随本报告归档。产品接口、数据库表、消息版本和 Compose 服务拓扑沿用基线。

## 第六章　测试环境与结果

开发入口为 `http://127.0.0.1:15173`，Java 为 `28080`。故障实验入口为 `25173`，冷恢复后的正式栈入口为 `http://127.0.0.1:35173`。各项目使用独立的运行目录、配置和数据卷。故障注入仅针对验收项目。操作前日常项目的容器已退出，实验选择容器时按独立项目标签定位。

环境为 WSL2 x86-64、Docker Engine 29.6.1、Compose 5.3.0、JDK 21.0.13.1、Maven 3.9.16、Node 24.22.1。浏览器测试使用项目锁定的 Playwright 1.65.1 和真实 Chromium。开发与正式工作器按仓库固定提交构建。开发测试启动独立真实 Redis，同时连接独立 MySQL。正式链路通过 Nginx、Spring、MySQL、Redis、RabbitMQ 和 Python 工作器执行。

| 测试组 | 总数 | 通过 | 跳过 | 失败 | 实际运行条件 |
|---|---:|---:|---:|---:|---|
| Java / JUnit | 47 | 46 | 1 | 0 | 真实 MySQL、临时 Redis、Spring Security、MVC 和事务 |
| KESearch / unittest | 228 | 228 | 0 | 0 | 工作器镜像，禁网 |
| PageIndex / unittest | 2 | 2 | 0 | 0 | 服务镜像，禁网 |
| Playwright / Chromium | 93 | 93 | 0 | 0 | 93 个用例完整执行，两个 worker，重试次数为 0 |
| 验收脚本 / unittest | 6 | 6 | 0 | 0 | 入库与冷恢复验收脚本的回归 |
| **自动化用例合计** | **376** | **375** | **1** | **0** | 逐例统计 |
| 正式栈流程（单列） | 4 | 4 | 0 | 0 | 入口与监控、消息及进程中断、备份前写入、全新目标恢复核验 |

正式栈的四个脚本阶段各计一次。自动化用例按测试框架逐例统计，同一用例内的 HTTP 断言、重复运行、截图和规模实验均单独记录。

仅跳过 Java 的 `FigureLiveTest.selectedFigureReachesPersistentTerminalStateAndCachedResultsAreReused`。该用例要求显式指定真实文档及 `JAVACAM_LIVE_FIGURE=fig-…`，并向配置的视觉模型提交选定图表。本轮未选择付费图表或启用模型凭据。其余图表、解释、对话的受控返回或离线退化测试不能证明在线模型效果。公开 GitHub 清单导入使用 `JAVACAM_GITHUB_TEST=1` 实际运行。出版社书目从 Crossref 获取了 187 条参考记录，用于真实游标及反向引用测试。

### T01–T10 情景验收

同一个自动化用例可以覆盖多个情景，表中情景号不再计入测试总数。

| 情景 | 输入或操作 | 通过条件及实际观察 | 核查入口 |
|---|---|---|---|
| T01 注册、登录与会话 | 两个独立会话，重名注册、短密码、缺失 CSRF、跨标签换号 | 重名 409、短密码 400、已登录会话缺少 CSRF 令牌时写入返回 403。旧标签页漏收广播后，重试复核身份并重新加载，写请求数为 0 | SessionReadingTest、platform-access、reading-consistency |
| T02 馆藏与规范路径 | 公共馆藏、规范任务编号、重复或畸形编号、允许编码的资源文件名 | 公共书目可查，非规范路由和编号被拒绝，同一图片的合法编码读回相同字节 | SessionReadingTest、references、routes |
| T03 原件与归属 | 上传合成 PDF，重启 Java 后原账号重登，第二账号访问列表和私有资源 | 上传者读回逐字节相同的 PDF。列表隐藏他人任务，详情、原件、reader、任务历史、导图、两种书目、笔记读取、重试和笔记写入共 10 项均为 404 | delivery.privateRequestsDenied |
| T04 PDF、章节和按页证据 | 真 PDF 的同页跨节、滚动、点击、目录切换及页级问答 | 基础模型综述第 5 页可区分 1.1 节的 27 条和 1.2 节的 6 条引用，返回原文、后续页和无引文小节的原断言通过 | knowledge-reading、questions、PageIndex |
| T05 导图与演进 | 演示读本、离线解析的分类树、失败后重试、真实引用返回原页 | 节点和证据可定位，桌面及手机演进可切换。主题树根标签在默认和回退字体下逐字排列 | atlas、knowledge-reading、architecture-reading、evolution-tree |
| T06 私人笔记、草稿和导回 | 两个窗口竞争首版，失败窗口继续编辑、刷新、导出。架构区域摘录跨版及同版导入 | 旧写 409，服务器保留先提交的版本。窗口草稿可导出，确认后可载入服务器版。异版导入被拒，同版导入保留页码、坐标，重号重新分配 | SessionReadingTest、reading-consistency、reading-notes |
| T07 阅读对话与个人工作台 | 已认证账号建立会话、保存回答、上传工作台清单、确认分类 | 会话与工作台隔离，重复保存回答维持一份笔记，公开清单读取可用 | ChatStorageTest、PersonalWorkbenchTest、reader-chat、personal-workbench |
| T08 任务发布与手工恢复 | 暂停 Java 消费结果，待合成任务第 1 次 reader 和回执均落盘，修改该回执中的快照摘要并恢复 Java | SQL 记录 STALE_INPUT，列表、详情均隐藏 reader。直接读 409，手工重试 202，原任务第 2 次成功后读 200。再次重试 409。原件、封存 PDF、reader 字节均已比对 | TaskPublicationVerifierTest、delivery.publicationRetry |
| T09 真实中断与监控 | 暂停 RabbitMQ 并终止 Java。175 页合成任务领取后终止工作器。重投命令和迟到事件。停止 Redis | 两种中断恢复。2 次重复命令未新增启动，迟到进度未覆盖终态，非法消息进死信。6 条实际投递的命令与结果消息通过 v1 Schema。缓存命中后停机回源成功。Prometheus 的 Java、KESearch、RabbitMQ 三个目标均 up，Grafana 16 个面板 | production、delivery |
| T10 冷备份恢复 | 停止独立源栈，在同一停写窗口归档 MySQL、RabbitMQ、KESearch 和 PageIndex，校验后恢复至全新命名卷和目录 | HTTP 重登读取同一版原件、页码 2、原短笔记与第 2 版富文本。双链恢复，旧写 409，另一账号的短笔记和笔记索引均为空 | seed、restored、压缩包 SHA256SUMS |

### 修复前后的行为

| 边界 | 基线表现及证据来源 | 本地验收结果 |
|---|---|---|
| 跨账号任务与参考文献 | 独立审查记录 MVC 参数与拦截器、路径识别与列表过滤存在分歧，可暴露标题或文件名 | 引用控制器仅接收拦截器已验证的任务编号，列表与详情先核对归属。SQL 缺主且带封存标记时隐藏 |
| 发布事件与文档版本 | 基线代码可以在校验成功事件完整结构前转成失败。公共任务后继版本缺少回执 SHA 绑定 | 校验字段类型、阶段、后继操作与摘要后再进事务，同一次尝试的状态和后继任务原子提交 |
| 已有 reader 的失败任务 | **本次在基线实测** SQL 为 STALE_INPUT，列表及详情均为 failed/无 reader，直接读 200、重试 409、attempt 仍为 1 | 同一故障在 T08 恢复到 attempt 2。代码只放行同文档、同版次且已失败的解析任务 |
| 笔记分层与并发 | 控制器直接调用 Mapper 并承担格式、版本校验。数据库已有修订条件。窗口冲突后继续编辑显示“保存中” | 服务层保留唯一键和条件更新。冲突持续可见，编辑不继续提交，标签页刷新可找回同版草稿 |
| 摘录与换号 | 导出包含 `ar-` 区域摘录，导入只接受 `ext-`。部分业务 POST 未传预期账号 | 两类约定格式按 PDF 版本导回。业务 JSON 写入默认比对打开页面时的账号 |
| 同页两个章节 | 本轮补齐公开读本后，首次完整浏览器运行 92 通过、1 失败。离线文本读本缺少云解析的位置包，第 5 页开头显示成下一节 | 用原 PDF 文本层唯一可匹配的行核对位置，已有用户正文和原件保持原样。原测试的章节、数量、链接、点击和滚动断言均保留 |
| 主题树根文字 | 独立审查记录回退字体下竖排叠字 | 根标签显式按字排列，保留完整无障碍名称，桌面和移动视口均检查字框 |

### 规模实验及风险

| 合成任务数 | 列表可见任务（含三篇演示） | 响应字节 | MySQL 每次返回的归属行数 | 每次检查封存路径的次数 | HTTP P95 |
|---:|---:|---:|---:|---:|---:|
| 100 | 53 | 12,608 | 50 | 53 | 51.78 ms |
| 1,000 | 503 | 114,758 | 500 | 503 | 92.84 ms |
| 5,000 | 2,503 | 568,758 | 2,500 | 2,503 | 282.16 ms |

独立正式栈的合成任务均分为本账号、其他账号、失主且有封存目录、历史无封存目录四组。每档预热 3 次，串行测量从请求到读完响应的 20 次耗时，逐次比对可见 ID 全集。P95 取排序后的第 19 项。归属行数取 MySQL performance_schema 在这 20 次请求间的返回行数差额。另发一次请求，用 strace 计数 Java 访问 `originals` 的文件系统调用。响应体、归属查询与工作区检查次数随规模增长。该实验与本机其他工作负载共用宿主机，样本量仅用于说明成本。

5 个单页合成 PDF 串行完成了解析、导图及演进链路。各次耗时保存在 delivery 中。样本使用空白页、无在线模型，不能据此估算真实长论文或付费服务的吞吐。早期测量与其原始提交一起保存在 Git 历史中。[历史性能报告](https://github.com/chencongqi77-alt/Chat2Flow/blob/8c91ceef58d80fdcb1769bdb45d6a9618f3e5cca/docs/performance-report.md)

## F01–F08 需求、实现和证据

审查材料提及 F01–F08，但提供的文件没有列出八个编号的原文。本表按现有产品操作定义本次报告的编号口径，方便与课程原稿逐项校对。

| 编号及可观察需求 | 实现代码 | 本轮证据 |
|---|---|---|
| F01 账号、会话与个人资源隔离 | [AccountService](../backend/src/main/java/org/javacam/account/AccountService.java)、[JobAccess](../backend/src/main/java/org/javacam/document/JobAccess.java)、[会话请求](../frontend/src/api.ts) | T01、T03。[双账号访问与重登](../scripts/test-task-delivery.py) · [跨标签页换号](../frontend/tests/reading-consistency.spec.ts) |
| F02 浏览公共馆藏、检索并打开文献 | [CatalogService](../backend/src/main/java/org/javacam/catalog/CatalogService.java)、[主题树](../frontend/src/atlas/TopicGraph.tsx)、[馆藏缓存](../backend/src/main/java/org/javacam/catalog/PublicCatalogCache.java) | T02、T09。[主题浏览](../frontend/tests/explore.spec.ts) · [Redis 缓存](../backend/src/test/java/org/javacam/catalog/PublicCatalogCacheTest.java) |
| F03 从馆藏或上传建立任务，追踪与恢复处理 | [上传服务](../backend/src/main/java/org/javacam/processing/ManagedUpload.java)、[任务事务](../backend/src/main/java/org/javacam/processing/TaskCoordinator.java)、[Python 文档计算](../services/kesearch/processing/pipelines.py) | T03、T08、T09。[回执校验](../backend/src/test/java/org/javacam/processing/TaskPublicationVerifierTest.java) · [进程中断](../scripts/test-task-delivery.py) |
| F04 阅读原文、章节、参考文献与页级证据 | [PDF 阅读器](../frontend/src/reading/DocumentPdf.tsx)、[ReferenceService](../backend/src/main/java/org/javacam/reading/ReferenceService.java)、[章节位置](../services/kesearch/reading_citations.py) | T02、T04。[书目](../frontend/tests/references.spec.ts) · [章节引用](../frontend/tests/knowledge-reading.spec.ts) · [物理页问答](../frontend/tests/questions.spec.ts) |
| F05 按综述导图与研究演进回到来源 | [导图计算](../services/kesearch/survey_map.py)、[演进视图](../frontend/src/reading/ResearchEvolution.tsx) | T05。[真实综述导图](../frontend/tests/knowledge-reading.spec.ts) · [演进与证据](../frontend/tests/architecture-reading.spec.ts) |
| F06 在文档内问答、管理对话和来源 | [ChatService](../backend/src/main/java/org/javacam/chat/ChatService.java)、[PageIndexService](../backend/src/main/java/org/javacam/reading/PageIndexService.java)、[会话 UI](../frontend/src/chat/SurveyChat.tsx) | T04、T07。模型回复使用受控数据。[持久化](../backend/src/test/java/org/javacam/chat/ChatStorageTest.java) · [阅读对话](../frontend/tests/reader-chat.spec.ts) |
| F07 个人笔记、摘录、文件导入导出 | [NotebookService](../backend/src/main/java/org/javacam/reading/NotebookService.java)、[编辑器](../frontend/src/reading/notes/NotePanel.tsx)、[导入导出](../frontend/src/reading/notes/files.ts) | T06、T10。[冲突与导回](../frontend/tests/reading-consistency.spec.ts) · [冷恢复](../scripts/test-upgrade.py) |
| F08 个人工作台与阅读资料管理 | [PersonalWorkbenchService](../backend/src/main/java/org/javacam/workbench/PersonalWorkbenchService.java)、[工作台 UI](../frontend/src/workbench/PersonalWorkbench.tsx) | T07。[工作台与公开 GitHub 清单](../backend/src/test/java/org/javacam/workbench/PersonalWorkbenchTest.java) · [工作台界面](../frontend/tests/personal-workbench.spec.ts) |

## 最终架构与技术栈

| 层次 | 版本、职责和持久化 |
|---|---|
| 浏览器与入口 | React 19.3.1、TypeScript 7.0.2、Vite 8.3.8、EmbedPDF 3.4.0、TipTap 3.35.2、React Flow、D3、Dagre、fflate。开发用 Vite，正式用 Nginx 提供 SPA 和同源 API。 |
| Java | JDK 21、Spring Boot 4.1.3、Spring MVC/Security、MyBatis Starter 4.1.0、JdbcTemplate 和事务管理。账号、文档归属、阅读记录、富文本、业务任务和 outbox 持久化至 MySQL 8.4.13。 |
| Python | Python 3.12.16、FastAPI 0.165.0、Uvicorn、KESearch/Deal_survey 固定源 `87fe6e56`、PageIndex 固定源 `d6b4a0a3`。使用 pypdf/PDFium 读取 PDF，共享工作区保存原件和产物，SQLite 保存命令、执行状态和待发表结果。 |
| 调度与缓存 | 开发为 local 调度。正式为 RabbitMQ 4.2.1、Java AMQP 客户端和 Python pika，使用持久队列、发布确认、inbox/outbox、重试和死信。Redis 8.2.3 缓存公共馆藏读取。 |
| 部署、观测、验证 | Docker Compose。Actuator、Micrometer、Prometheus 3.5.0、Grafana 12.3.1。JUnit Jupiter 6.0.3、Python unittest、Playwright Chromium、JSON Schema。GitHub Actions 保存离线验收流程，本轮结果来自本机。 |

这是一个模块化 Java 后端及独立 Python 计算服务。各端通过 REST、RabbitMQ 和同一工作区协作。在线 MinerU、模型提供商与视觉服务是可选路径。[架构](architecture.md) · [部署](deployment.md) · [任务协议](task-protocol.md)

## 变更文件与原因

路径以仓库根目录为起点。以下缩写仅用于列出路径，Java 主包为 `backend/src/main/java/org/javacam/`，Java 测试包为 `backend/src/test/java/org/javacam/`。

| 文件 | 修改原因 |
|---|---|
| Java 主包 `document/JobAccess.java` | 统一结构路径、书目任务参数、直接与批量访问的封存标记判断。 |
| Java 主包 `reading/ReferenceController.java` | 两个书目入口使用同一个已授权的 request attribute。 |
| Java 主包 `processing/WorkbenchController.java` | 从 MVC 路径转发，按已提交状态控制 reader 等资源读取，处理已有 reader 的人工重试。 |
| Java 主包 `processing/TaskRelay.java`、`processing/TaskPublicationVerifier.java` | relay 管理消息收发、确认及拒收。独立校验器验证结构、回执、原件、快照和后继版本。 |
| Java 主包 `processing/TaskCoordinator.java` | 数据库事务内按现有任务与版本锁定失败尝试、递增 attempt、登记 outbox 并发布终态。 |
| Java 主包 `reading/NotebookController.java`、`reading/NotebookService.java` | HTTP 身份、状态与响应在控制器，格式、文档版本、修订和持久化在服务。沿用 NotebookMapper。 |
| Java 测试包 `catalog/SessionReadingTest.java`、`processing/TaskPublicationVerifierTest.java` | 在真实认证和数据库测试中增加身份、规范输入及失主断言。增加回执成功、损坏、错版和异常结构测试。 |
| `frontend/src/api.ts` | 给业务 JSON 写入设置当前页面账号的默认期望值。 |
| `frontend/src/reading/notes/NotePanel.tsx`、`files.ts` | 保留冲突状态和草稿、允许导出与确认重载，识别已有架构摘录编号。 |
| `frontend/src/atlas/TopicGraph.tsx`、`graph.css` | 固定根标签逐字排版及无障碍名称。 |
| `frontend/tests/reading-consistency.spec.ts`、`atlas.spec.ts` | 三条浏览器回归覆盖两窗口冲突、真实文件往返和换号写保护。原主题树用例增加字框检查。 |
| `services/kesearch/reading_citations.py`、`architecture_figures.py` | 修复真实离线读本同页跨节的位置映射，复用 PDFium 串行锁和已有文字定位代码。 |
| `scripts/test-task-delivery.py` | 对真实故障项目增加十项访问检查、原件字节比对和回执损坏后重试的整链断言。 |
| `scripts/test-upgrade.py`、`scripts/test_restore_evidence.py` | 向冷备种子写两版笔记与双链。恢复后核查正文、版本、隔离、原件。单测证明校验能发现内容或链接丢失。 |
| `.github/workflows/verify.yml` | 增加脚本单测、浏览器 JUnit 及 seed/check JSON 工件。 |
| `README.md`、`docs/architecture.md`、`docs/deployment.md`、`docs/task-protocol.md`、`docs/pdf-reader.md` | 同步验收入口、责任边界、故障操作说明、版本协议和笔记冲突操作。 |
| `docs/report-evidence.md`、`docs/evidence/final-20261210/acceptance.json`、`restored-reader.png` | 归档本轮报告、逐用例状态、正式栈断言、规模数据及恢复后真实界面截图。 |

## 运行记录与复核

[逐例状态、正式栈断言与备份摘要](evidence/final-20261210/acceptance.json) · [恢复后第 2 页实拍](evidence/final-20261210/restored-reader.png)

测试日志在本机 `~/c2f-final-1210/logs/`。开发栈最终轮使用 `verified-dev.log`、`verified-browser.xml` 和 `surefire-final/`。正式栈和规模实验对应 `5215dca-*.json`，四个冷备归档对应 `~/c2f-final-1210/backup-5215dca/SHA256SUMS`。源正式项目 `c2f-final-1210-prod` 在冷备时停止，开发项目 `c2f-final-1210-dev` 和恢复项目 `c2f-final-1210-verified` 保留运行。浏览器截图取自恢复项目，已通过登录会话、文档 SHA-256、物理页码与笔记修订号四项比对。

1. 从隔离项目的配置启动 `scripts/dev.sh up --pageindex`，以 `scripts/test.sh --workers=2 --reporter=line,junit` 执行 Java/MySQL/Redis、禁网 Python 测试、两个服务写入检查、状态代理比对及浏览器回归。使用真实公开 RAG 读本、仓库内三篇演示读本，借助 `scripts/prepare-reading-fixture.py --paper 2302.09419` 指定隔离工作区 `--workspace "$JAVACAM_RUNTIME_DIR/kesearch/workspace"`，从固定 PDF 离线生成基础模型读本并检查 101 节、573 引用、69 节点。浏览器认证、数据存储和指定公开样本走真实服务，模拟异常、提供商返回或界面边界的用例沿用项目受控接口。
2. `python3 -m unittest discover -v -s scripts -p 'test_*.py'` 运行脚本测试。正式项目设置 `COMPOSE_PROFILES=pageindex,monitoring`，从 `scripts/prod.sh up` 启动。`test-production.py --monitoring --fault-project …` 和 `test-task-delivery.py --fault-project …` 通过正式入口执行，后者的 JSON Schema 验证使用 jsonschema 4.25.1。
3. 运行 `test-upgrade.py seed` → `prod.sh down` → `prod.sh backup`。在另一项目名、空的 MySQL/RabbitMQ 卷和空的业务目录中，使用匹配的私有凭据执行 `prod.sh restore` → `prod.sh up` → `test-upgrade.py check`。SQL 与工作区来自同一停写区间。会话和私密测试账号保存在仓库外。

### 开发过程中的失败与重跑

- 初始开发栈使用默认样本，原有的 90 条浏览器用例通过 80 条、条件跳过 10 条。涉及基础模型读本 3 条、RAG 读本 5 条、出版社书目 2 条。逐项名称、原因已记录在 JSON 的 `earlierBrowserRuns`。补齐隔离工作区后，全部 93 条均进入执行。
- 开发中的 9 条定向检查有一次 8 通过、1 失败，笔记导出的下拉菜单未显示。补齐样本后的首轮 93 条有 92 条通过，余下一条暴露了真实 PDF 第 5 页的章节定位问题。修正位置映射后，原用例单独复跑通过。
- 实现提交首次全量浏览器运行有 92 条通过、1 条失败。Vite 日志记录 `Failed to fetch dynamically imported module`，涉及 `src/explore/Domain.tsx`，页面显示「平台暂时无法打开」。现有记录不能判定该次模块请求失败的底层原因。复核采用同一提交、相同断言及两个 worker，从开发栈启动脚本重新运行全套。最终计数见第六章，历次运行独立保留。

## 发布前空库复现

从 GitHub 的 `main`（`8c91cee`）作轻量检出，再应用本地交付分支的已提交改动。该检出直接按固定提交获取两个上游仓库，单独生成凭据并使用全新 Compose 卷。构建复用了本机 Docker 构建缓存。应用启动和公共数据导入均未挂载已有数据库或阅读工作区。

| 检查项 | 实际结果 |
|---|---|
| 完整馆藏核验 | 当前完整原件目录与 GitHub 同版清单逐份比对，1,192 份 PDF 的路径、大小、SHA-256 均通过，2 条仅有来源页 |
| 空 MySQL 导入 | 1,194 条在架题录、12 个一级主题、81 个二级主题。按页读回全部题录，ID 与 PDF 路径逐一符合 Git 索引 |
| 公开引用快照 | 新库包含 108,214 条被引文献和 203,283 条引用关系，分别等于 Git 快照的记录数与关系数。正式 API 返回前 20 项 |
| 新账号的阅读入口 | 3 篇演示读本的详情、目录、PDF、导图、演进共 15 个资源全部返回 200。HTTP 下载的 3 份 PDF 与检出文件逐一比对 SHA-256 |
| 浏览器复核 | 正式入口上的 3 项 Chromium 验收通过，涵盖引用榜单、引用来源跳转及新账号打开三篇演示读本。结果见逐例 JSON 的 `releaseCleanCheckout` |
| 隔离与上游依赖 | 9 个正式栈服务均健康，访客的任务请求返回 401。启动使用 KESearch `87fe6e56` 和 PageIndex `d6b4a0a3` |

新实例只预置公开数据。个人账号、笔记、上传和对话从空状态开始。第六章的 93 项浏览器结果使用了额外样本，其中 RAG 读本为 MinerU 解析的 34 节版本。仅使用 Git 原件离线解析该论文得到 19 节。覆盖同一组章节定位断言需要相应版次的读本。出版社书目可以用 `python3 scripts/cache-references.py doi:10.1109/access.2024.3365742` 获取到默认开发工作区。基础模型综述的准备脚本和观测数量见前文。公共馆藏空库验收由正式栈测试持续执行。[正式栈验收脚本](../scripts/test-production.py)

## 剩余风险

- 部署以单 Java 实例和单个工作区所有者运行。冷恢复需要计划停机。本轮覆盖同版本恢复，跨版本数据库迁移与多副本切换仍需单独验证。
- 老工作区若既没有所有者记录又没有封存标记，单靠文件无法区分历史公共任务与私人上传。此类数据必须成套恢复并核对来源。
- 完整性校验可以恢复“原件和 reader 完好、回执损坏”的情况。原件本身损坏时应从同一时点备份恢复。模型服务已接收请求而本地未持久化时，重启仍可能重复外部调用。
- 草稿使用每个标签页的 sessionStorage，受浏览器容量、清理策略和关闭标签页影响。冲突状态下导出的文件可作为长期副本。离线位置需要当前版 PDF 中唯一可匹配的文字行，复杂多栏、旋转页和扫描页仍有定位限制。
- 开发服务曾出现一次领域页模块加载失败，复核时仍需留意。全量任务列表的线性费用见规模实验。导图计算脚本 `services/kesearch/survey_map.py` 有 1,861 行，后续拆分需要保持原文页码、节点父子关系与证据归属。较大的前端构建分块和 React 编译器指令警告仍存在。本轮未做付费模型质量评估，未测公网并发或多机吞吐。
