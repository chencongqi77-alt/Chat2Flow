# Chat2Flow 工程化整改与生产验收

2026-12-10。在初始源码提交 `82d8182` 的基础上，本次整理了业务源码所有权、部署配置、任务与存储边界，以及版本化交付流程。以下命令与记录适用于单 Java 实例、单工作区所有者的 Compose 部署。

## 审查与整改

| 审查发现 | 实施与兼容处理 |
|---|---|
| 早期构建从 GitHub 取历史 KESearch 和 PageIndex，随后过渡到仓库根部业务包与 Vite 跨目录引用 | Deal_survey 0.1.0 归入 services/kesearch，保留包入口、算法和测试。SPA 自有阅读器 CSS。PageIndex Flash 0.2.10 仅携带运行所需源码、词表、字符映射和 MIT License。发布与运行只使用当前提交。 |
| 正式入口沿用 localhost 检查和开发端口，备用 MinerU 进程运行在宿主机 | Web 默认回环 32000，可配置公网 Host、精确 Origin 和 HTTPS。Nginx 保留 Host，Spring 继续执行会话、CSRF、审核及资源隔离。备用下载器由可选 Compose profile 管理并仅共享 Unix socket。 |
| dotenv 有两套解析规则，状态查询与构建、凭据初始化、启动相互耦合 | Compose 解析配置，Bash 仅导出允许的变量。保留原密码与兼容项目名。开发/生产使用独立目录。build、pull、up、update、status、doctor、backup、restore 可以独立执行。 |
| 正式部署必须携带源码，资源使用和镜像命名不易预测 | 应用镜像支持版本/提交标签。版本发布工作流提供 GHCR 及轻量部署包。可选低资源文件约束常驻服务、串行构建。私有镜像源和离线传输按项目配置。 |
| Java 内置馆藏与 worker 挂载可能漂移，数据 URL 可能跟随分支变化 | Java 与 worker 共读一份发布目录。保留历史 UUID 输入、原件摘要、任务和页码。按需下载固定版本或 HTTPS 镜像的 PDF，流式验证完整性，原子发布，复用已有原件。完整 1,192 份原件及 Git 历史保留在原位置。 |
| 表结构由启动脚本重复执行，SQL 与文件恢复存在一致性要求 | 引入 Flyway 版本迁移、旧库基线和迁移记录。持久任务仍通过 Java 事务 outbox、RabbitMQ、Python SQLite inbox 和产物版本验证推进。冷备份按同一停止点归档卷及共享工作区。 |
| 外部用户可触发多步付费工作 | 入口限速，MySQL 按 UTC 日保留账号与全局任务配额，按用户限制待解析上传、上传字节、模型请求。worker 在真实调用前扣除 SQLite 模型/MinerU 额度，并限制全局与账号并发。上传和按需下载保留磁盘余量。 |
| 导图正文证据、表格引文归属、演进连线测量和笔记回执混在大型模块 | 分别归入 survey_evidence、survey_table_citations、EvolutionConnections、useNoteDelivery。既有分类、引文核验和阅读交互继续由针对同一功能的用例验收。 |

固定上游提交、版权和许可见依赖清单。账户、笔记、任务和文献 ID 保留原语义。`JavaCam` 数据库表、配置键和消息头继续兼容已有数据与程序。[上游说明](upstream.md) · [架构图](architecture.drawio) · [任务状态契约](task-protocol.md)

## 验收方法与记录

使用独立 Compose 项目、配置文件、运行目录和端口。稀疏克隆源为本机待交付 Git 提交，首次检出后禁用 Git 协议。业务资源全量回归另使用两个历史公开读本和一份已缓存的 DOI 书目。回归输入均与生产的空工作区隔离。

| 验收项 | 运行方式与结果 |
|---|---|
| 源码与轻量检出 | 深度 1、blob:none、三份演示 PDF，构建 backend、web、kesearch、pageindex。保持 GIT_ALLOW_PROTOCOL 为空启动，含备用下载器和监控在内的 10 项服务健康。 |
| 非 localhost | 使用 Linux 的非回环 IPv4 和端口 32000，经 Nginx 注册、登录、上传及精读。1,194 条题录、20 条高频引用、3 个读本的 15 项资源通过。未允许的 Host、Origin 和缺失 CSRF 的请求均为 403。保持原 Host 的 TLS 代理通过自签测试证书校验，拒绝错误的 HTTPS Origin。 |
| 按需获取 | 轻量检出没有 2404.00938v2.pdf，首次打开得到 69,973 字节，SHA-256 为 e586202091504873695daf6432a2be992db8ad0f264e27ac6c80399cbbbff78c。再次打开复用相同任务。worker 回归还覆盖中断、摘要不符、镜像重试和重启复用。 |
| 可恢复任务及权限 | 5/5 单页上传完成。暂停 broker、终止 Java、解析时终止 worker 后恢复。6 个消息信封通过校验，2 个重复命令幂等，过期进度被忽略。首次产物验证失败后读本返回 409，重试后 attempt 2 成功。10 次跨账号资源访问被拒绝，原用户重登读到相同 PDF。 |
| 预算及模型 | 可重复的本地模拟覆盖对话、译文、图片、MinerU 回执及额度边界。真实 Java 入口在账号每日配额耗尽时返回 429。并发 SQLite 事务及并发模型请求分别验证共享预算和账号隔离。 |
| 旧数据迁移 | 将既有测试冷备恢复到全新的命名卷。Flyway 记录基线 0，随后 SQL 与 Java 迁移执行至 V12。原账号、PDF 字节、阅读页 2、笔记正文与修订 2、双链及所有者隔离通过。旧修订写入返回 409。独立状态查询保留了配置、凭据和锁文件的修改时间。 |
| 监控与资源 | Redis 暂停时分类回源 MySQL。Java、Python、RabbitMQ 三项指标可抓取，Grafana 配置了 16 个面板。低资源配置下业务验收后观测到 MySQL 302/576 MiB、Java 262/640 MiB、worker 70/768 MiB、RabbitMQ 98/384 MiB。数值为采样点，大文档和繁忙时段需按实际负载定容。 |

复核入口为 scripts/test.sh、scripts/test-production.py、scripts/test-task-delivery.py 和 scripts/test-upgrade.py。脚本使用独立测试账号。测试发布镜像归档使用项目自有标签。真实旧库迁移同时保留原始备份。

### 回归结果与交付验证

| 范围 | 实测 |
|---|---|
| Spring Boot / MyBatis | 最终 Java 套件 47 项中 46 项通过，含公开 GitHub 清单及 arXiv 摘要导入。1 项真实付费视觉端点用例按运行条件跳过，另以模拟 HTTP 端点验证图表分析。 |
| Python | 正式 worker 镜像在无网络容器中通过 232 项，PageIndex 通过 2 项。Deal_survey 默认依赖下 60 项通过、4 项可选检查跳过。在临时容器安装上游声明的两个固定 full 依赖后，64 项全部通过。 |
| 前端与部署脚本 | Chromium 93/93，通过桌面及移动视口回归。部署脚本测试 9/9。开发启用 RabbitMQ 后，上传、解析、导图与演进完成。 |
| 对话、翻译与图表 | 生产端到端连接兼容 Chat Completions 的本地模拟器。译文返回预期值，对话答复可追溯到第 1 页，图 fig-15 的分析绑定第 2 页，重复请求复用原结果。SQLite 中三种模型操作均记入发起账号。 |
| 公网入口与配额 | 使用自签测试证书建立 TLS，Secure 会话 cookie 随注册 201、登录 204 和随后读取账号生效。25 次登录请求中出现 4 次入口限流 429。缺少内部令牌读取 worker 返回 403。 |
| 无源码交付 | 从最终应用提交 `afbd4c5` 的全新浅克隆构建镜像。另起 Alpine Linux 3.25 隔离引擎（Docker 29.10.1），初始容器数、镜像数均为 0，外层网络为 none。导入同架构镜像包、校验并恢复冷备，使用无 .git、无 Java/Python/SPA 源码的轻量包执行 `up --pull never`，10 个服务均健康。原有账号和笔记恢复成功。离线再次打开此前按需下载的论文，读到同一 69,973 字节原件。 |
| CI/CD | actionlint 验证工作流语法，Compose 验证 source、images 与低资源组合。标签发布步骤配置完成，实际 GHCR 推送与 GitHub Release 上传尚待仓库维护者执行。 |

轻量部署包约 14 MiB，可选 Linux amd64 离线镜像包约 912 MiB。正式镜像没有安装 Deal_survey 的可选测试依赖。测试平台为 Linux 容器和 WSL2/Docker Desktop，非回环 HTTP、测试 TLS 反代、空引擎和无外网启动均经过实测。[机器可读验收记录](evidence/production-refactoring-20261210.json) · [历史课程验收](report-evidence.md)

## 生产部署指令

首次从源码部署时使用 README 的轻量检出命令。在服务器填写本机可用地址及可选服务凭据后执行下列命令。

```bash
./scripts/prod.sh init
# 在 .env 中设置 WEB_PORT=32000、WEB_BIND 与 CHAT2FLOW_PUBLIC_ORIGINS
# HTTPS 代理部署另设 SESSION_COOKIE_SECURE=true
export LOW_RESOURCE=1 COMPOSE_PROFILES=pageindex
./scripts/prod.sh doctor
./scripts/prod.sh build
./scripts/prod.sh up
./scripts/prod.sh status
```

使用对应版本发布包时，用 `scripts/prod.sh pull` 获取镜像后直接 `scripts/prod.sh up`。版本更新前先做冷备份。首次 GHCR 发版需要仓库维护者推送版本标签和 GitHub Packages 写权限。本地测试不代表远端已经发布。公网域名、可信证书、目标机器防火墙和真实付费服务的可用性取决于实际部署环境。公共后台任务和无账号标记的旧任务受全局提供商额度约束。按需 PDF 镜像必须提供与清单相同的字节。实际大规模负载、长期存储增长与多实例调度超出这轮单机验收。[部署、恢复与完整配置](deployment.md)
