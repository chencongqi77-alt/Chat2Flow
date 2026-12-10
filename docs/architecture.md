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
| `catalog` | 题录、分类、搜索、馆藏引用榜、公共 DTO、SQL 导入和两项公共缓存。提交后切换缓存代际。保留馆藏指纹、下架清理及旧访问接口。 |
| `document` | 共享工作区、版本识别、原件、任务资源所有者、下架判定和登记服务。 |
| `reading` | 阅读记录、笔记、参考文献、图表与 PageIndex 证据。引用文件在事务外准备，发布事务内重新核对输入。 |
| `chat` | 会话、轮次、图片、引用、历史游标、租约和条件完成。各账号按文档隔离。 |
| `workbench` | 用户清单、附件、候选分类方案、用户选择及独立整理 worker。 |
| `processing` | 上传编排、授权后的内部文档读取、RabbitMQ 命令和结果、超时与待投递恢复。 |
| `config`、`common` | Spring Security、请求来源、审计、健康检查、索引升级和有限范围的 JSON 错误约定。 |

Mapper 留在拥有业务数据的模块。包依赖测试覆盖模块环路、跨模块 Mapper、根包启动类和基础边界。MyBatis 继续使用注解 SQL。原有数据表沿用原名。新增任务记录和投递记录，以及经 EXPLAIN / ANALYZE 验证的索引。[后端源码](../backend/src/main/java/org/javacam) · [边界测试](../backend/src/test/java/org/javacam/ModuleBoundariesTest.java)

任务的列表、详情和参考文献使用相同的归属判定。JobAccess 检查任务路由的规范形式，书目控制器只消费拦截器已核对的单个 `jobId`。按公共馆藏 `surveyId` 的查询继续可用。带 `originals` 封存标记的上传在 SQL 所有者丢失时，对列表隐藏并对直接访问返回 404。旧式无封存标记工作区依靠同一时点的整套备份恢复。[归属检查](../backend/src/main/java/org/javacam/document/JobAccess.java)

## 计算、版本和消息

生产的解析、导图、演进及中文摘要由 Java 在业务事务中登记任务。RabbitMQ 发布确认后标记投递成功。Python 先提交卷上的 SQLite inbox 再确认 Rabbit 消息。每类计算有独立执行槽，结果事件进入本地持久 outbox。Java 对返回的文档、版本、attempt、状态和产物进行复核。模型调用共用每进程并发限制。单 Java 实例和单个 Python 工作区所有者是当前部署配置。聊天、个人工作台继续使用各自已有的业务租约。短时翻译、图表、页问答和原件读取保留原 REST 契约。[消息状态、重试和恢复](task-protocol.md) · [机器契约](../contracts/document-task-v1.schema.json)

馆藏引用快照只包含公开被引文献、可用外链和在架综述的去重引用关系。后端按指纹在同一事务中更新 MySQL 引用表，查询时按当前馆藏分类聚合。知识地图首页、领域和专题共用一个页签组件。[引用表结构](../backend/src/main/resources/schema-citation-ranking.sql) · [馆藏页签](../frontend/src/explore/CitationTabs.tsx)

上传流同时计算 SHA-256，文件与计算结果关联到同一文档版本。旧卷上的原件首次使用时核验。在支持 Unix 文件身份与 ctime 的文件系统上复用已验证的摘要，替换或修改文件会使缓存失效。Python 通过 FastAPI 和应用级路由直接调用固定上游计算与存储逻辑。公共引用更新时维护索引，普通状态查询复用已有快照。密钥留在提供商调用方。[Python 计算服务](../services/kesearch) · [文档与 SQL 实验](experiments/backend.md)

## 浏览器

生产只生成一个 HTML。React 管理进入、离开、登录、URL、视图和请求生命周期，按需加载知识地图、阅读器和旧专题树。同一篇的视图共享 PDF 实例，切换文档或退出阅读器后释放。聊天初次获取最近一页，轮询当前状态，终态按游标合并新消息。联调 fixture 继续在 Vite 中运行。浏览器、Java 与 Python 对私有数据分别执行会话清理、资源授权和内部凭证检查。[前端实现和实测](experiments/frontend.md)

## 阅读器 AI 对话

1. **组装问题。** EmbedPDF 提供选文与 PDF 物理页码，前端暂存在对话草稿。发送时，[输入框](../frontend/src/chat/ChatComposer.tsx)合并问题和选文。「生成简述」走已有的 `brief` 服务端模式，其余四个[快捷技能](../frontend/src/chat/readingPrompts.ts)将提示词随普通文本发送。HTTP 请求沿用现有对话接口。
2. **入队和检索。** [Java 对话模块](../backend/src/main/java/org/javacam/chat)校验用户、综述和请求，保存本轮消息并交给后台任务。[Python 阅读服务](../services/kesearch/reading_chat.py)在当前文档版本内检索，先按显式引用的章节限制范围，再优先匹配选中页的文字。选文和页码只是检索线索。回复中可定位的来源来自检索到的段落。
3. **生成和展示。** 工作器优先使用 `CHAT_ALIYUN_API_KEY`，留空时沿用通用密钥。两者均为空或缺少模型配置时，文字请求返回本地原文摘录，新增图片请求会提示配置视觉模型。配置有效但提供商请求失败时，界面报告失败。浏览器轮询排队和处理状态，再按游标取回回答。Markdown 在前端渲染，保留数字引用与页码定位。
4. **保存回答。** 用户点「保存至笔记」后，[回答转换逻辑](../frontend/src/chat/answerContent.ts)将问题、选文、回答和来源转为笔记块。编辑器按回答 ID 去重并追加到当前笔记，沿用下文的修订号校验。整个流程不新增数据表或公共 API。

可用[浏览器回归用例](../frontend/tests/reader-chat.spec.ts)复核阅读流程，用[离线服务测试](../services/kesearch/test_reading_chat.py)复核选文范围、模型配置和引用校验。

## 阅读笔记

[阅读器笔记模块](../frontend/src/reading/notes)使用 EmbedPDF 的页面坐标记录文字选区和矩形区域，缩放或调整分栏时重新计算屏幕位置。Tiptap 编辑器把摘录作为带有稳定块 ID 的正文节点。仅高亮的选区单独记录。区域图片由对应版本的原始 PDF 按需渲染，备份时需要同时保留 MySQL 和阅读工作区中的原文。[使用与导出指南](../README.md#pdf-阅读与双链笔记)

NotebookController 从 HTTP 请求取得当前账号并返回响应。NotebookService 校验正文、链接、PDF 版次和修订号，以唯一键首次创建，或按客户端修订号条件更新。并发冲突返回 409。[控制器](../backend/src/main/java/org/javacam/reading/NotebookController.java) · [笔记服务](../backend/src/main/java/org/javacam/reading/NotebookService.java)

[NotebookMapper](../backend/src/main/java/org/javacam/reading/NotebookMapper.java) 读写 MySQL 的 `reading_notebook` 表。启动时通过[账号表初始化脚本](../backend/src/main/resources/schema-users.sql)建表。主键由账号、阅读任务 ID 和原文 SHA-256 组成，正文 JSON、标题、出站链接、修订号与更新时间一起保存。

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
| 账号、馆藏 | `/api/session`、注册/登录/登出、`/api/taxonomy`、`/api/surveys`、`/api/search`、主题题录及旧馆藏资源。`/api/catalog/citations` 返回当前范围的高频引用文献，`/api/catalog/citations/{id}/surveys` 返回引用该文献的在架综述。 |
| 阅读、上传 | `/api/papers/read`、`/api/jobs`、每文档的 PDF、目录、导图、演进、图表、章节引用、翻译、摘要、任务、重试和提问；`/api/reading-history`、`/api/reading-records/{job}`、`/api/references`。 |
| 对话 | `/api/jobs/{job}/chats`、会话详情、`/{id}/status`、`/{id}/messages` 游标、附件以及幂等提交。 |
| 个人工作台 | `/api/personal-workbenches` 下的清单导入、附件、方案和目录确认。 |
| 运行管理 | 公共 `/api/status`，内部 worker 计算/文件路由、Actuator 就绪和指标、KESearch 与 RabbitMQ 抓取端口。 |

### 阅读器右侧的架构解读

在「综述导图」或「研究演进」中选择一个节点，右栏会解释它在论文中的位置。有两个分支各自的证据时，可以对照它们的区别。点击「核对依据」可展开原句，用页码回到 PDF。点击「加入笔记」可保留当前解读和出处。

#### 接手前后，同一个节点有什么变化

对照对象是《Attacks, Defenses and Evaluations for LLM Conversation Safety: A Survey》中的 *Expression-level methods*。左边是接手时保留的截图，右边是当前版本重新打开同一节点的本地实测。接手时的代码基线为 `a232b94`。

| 接手时的右栏 | 当前版的右栏 |
| --- | --- |
| [![接手时，选中节点后右侧显示服务尚未配置](experiments/architecture-reading-baseline.png)](experiments/architecture-reading-baseline.png) | [![当前版，同一节点右侧出现原图、比较和逐条依据](experiments/architecture-reading-current.png)](experiments/architecture-reading-current.png) |

| 读者想做什么 | 接手时已有的能力 | 当前版的变化 |
| --- | --- | --- |
| 看懂当前节点 | 接口已接收所选节点、父级及相邻节点信息。生成成功时，右栏显示一段摘要。旧截图记录的是当时的「当前服务尚未配置架构解读」状态。 | 同一节点显示为「表达层面的方法」，可沿章节路径回看它的位置。导读下方可核对第 4 页原文。 |
| 把节点放回论文原图 | 可以从来源列表跳回 PDF，右栏当时没有并列展示原图和解读。 | 直接显示第 2 页图 2 的局部，可放大或查看原页。本例高亮的是所属分类 §2.1.2。细分方法的解释还要看正文。 |
| 理解相邻节点的区别 | 摘要可利用相邻节点的名称，读者需要自行在来源列表中核对差异。 | 「这两个节点如何区分」分别取两个分支的材料。每段比较都可以展开依据。本例的比较指向第 4、5 页。 |
| 把读到的内容留下来 | PDF 阅读器已有笔记功能。 | 右栏可将这次解读、页码和所选图表的出处加入已有笔记。有原页坐标时会带上区域摘录。后续沿用[笔记保存与 Obsidian 导出](pdf-reader.md)。 |

这组截图用于比较使用方式。两次运行的模型配置不同，不能用旧截图中的空状态衡量摘要质量。下面的第二组对照使用同一篇论文、同一对节点和同一本地模型，检验取证方式对解读内容的影响。

#### 从上传到看到解读

| 何时 | 程序和模型各做什么 | 读者得到什么 |
| --- | --- | --- |
| 论文解析完成 | 程序读取这份 PDF 的目录、正文块、图表及导图，保留节点关系、物理页码和可用的位置。 | 后续定位到的是这份 PDF 中的章节和原图。 |
| 读者选中节点 | 前端请求 `POST /api/jobs/{job}/architecture-reading`。父节点按章节号与标题找本章开头的总述。比较分支时，分别找各自的正文。选中代表论文时，只取综述中对应引文附近的材料。 | 全文导读可在同一篇综述中复用，节点说明和比较依据随选区变化。 |
| 程序准备证据 | 若命中的句子包含「它」「这种方法」或英文中的同类指代，尽可能带上紧邻的前一句。两句跨文本块时分别保留页码。不跨章节、图注或不连续的块拼接。图表按图号、正文引用或图中标签匹配。 | 读者能区分图表所在页和讲解依据所在页。缺少可靠配图时只显示正文。 |
| 生成中文解读 | 有缓存时直接读取。需要生成且有模型可用时，前端通过 `explain=true` 请求生成。**大模型根据选出的原文写中文，程序核对引用编号和位置**。图表讲解需要图注和明确引用该图表的正文。 | 首次可先看原文和原图，生成后再看中文解读。模型不可用或依据不足时，仍可查阅已有原文。 |
| 读者核对或保存 | 展开每条解读的「核对依据」，可查看所用原句、跳回原页或将解读加入笔记。 | 可以独立判断模型的概括是否保留了原文里的对象、条件和不确定性。 |

如果导图里只给出文献编号，程序先核对本篇综述的文献表，再找正文中实际引用该编号的句子。列表、区间和单条引用都可以匹配，优先使用当前章节及主题相符的句子。参考文献条目、图注和公式不能当作正文依据。编号有歧义或未在正文中找到时，不根据论文标题补写结论。例如幻觉综述的知识边界图列有文献 `[149]`，而第 9 页正文把它和 `[353]` 并列作为法律问题的例子。展开「核对依据」即可查看整句并跳回第 9 页。

右栏分别标注**导读、节点区别、原图说明**的状态。「已生成」仅表示这一项有通过依据校验的中文解读。「生成中」表示该项已随本次请求提交，结果会在请求结束时返回。「可看原文」或「原文对照」表示有材料可核对，中文解读尚不完整。「缺对照依据」表示没有两边各自的原句，「无对应图表」表示当前节点未匹配到图表。代表论文不做两个节点的比较。切到备用图只展示该图，不沿用首图的解读。

**配置与缓存。** 本地实测采用 Qwen2.5 1.5B。工作进程可通过 `ARCHITECTURE_LOCAL_URL`（以 `/v1` 结尾）和 `ARCHITECTURE_LOCAL_MODEL` 连接支持 JSON Schema 的本地服务。没有设置本地地址时沿用已有的云端模型配置。解读缓存在任务的 `reading/architecture/v1/`。文档、解析结果、导图版本、生成规则、模型配置或依据改变后，相应结果会重新计算。

**原图的边界。** 只有能确认位置的标签才支持图内联动。对于已校准的 PDF 版本，可以沿用 `reading-guides/` 中的显示名称、裁剪范围和导航。示意稿中的叙述不参与生成。打开面板不会自动上传图像。已有图像解析结果只有与当前文档、模型、原图、图注及页码匹配时，才单独展示模型识别的关系。

#### 内容质量对照，两版怎样解释同一对分支

《A Survey on Hallucination in Large Language Models: Principles, Taxonomy, Challenges, and Open Questions》没有制作过示意稿。复现时在导图选择「Hallucination Causes (§3)」，保留同一张第 4 页图 1，比较「Hallucination from Data」和「Hallucination from Training」。

| 核对处 | 已接入原图、尚未修正取证时 | 当前版 |
| --- | --- | --- |
| 父节点总述 | 从图所在的小节取到第 3 页的句子，显示“定义了 LLM 的概念”。 | 从第 7 页第 3 章开头取证，解释作者按数据、训练、推理三方面划分成因。目录同步选中第 3 章。 |
| 数据分支 | 提到语料规模与数据质量，未交代具体收集方式。 | 第 8 页两句原文说明，启发式收集有助于获取大规模语料，也让质量更难保持一致，错误信息可能混入。 |
| 训练分支 | 只取到含有 *it* 的后一句，中文写成“它提高了效率”。 | 第 10 页同时展示前一句，明确这里指从左到右、仅凭前文预测下一个词元的训练目标，然后解释这种方式可能限制模型捕捉复杂上下文的能力。 |

[查看修正前的页面](experiments/architecture-reading-causes-before.png) · [查看当前页面和展开的两段依据](experiments/architecture-reading-causes-after.png)

图 1 能确认这两个节点是并列分支。正文进一步说明，数据分支追问训练材料中有什么问题，训练分支追问模型从材料中学习的方式有什么局限。这次验收核对了第 7、8、10 页，并实际点回第 10 页。另有 33 项后端测试、10 项浏览器测试通过。该结果覆盖上述本地用例，不能保证每篇综述的章节都能可靠匹配，或每段生成文字都准确。

维护入口包括[面板与图表匹配](../services/kesearch/architecture_panel.py)、[证据选择与中文生成](../services/kesearch/architecture_v1.py)、[前端面板](../frontend/src/reading/ArchitecturePanel.tsx)和[取证回归测试](../services/kesearch/test_architecture_v1.py)。
