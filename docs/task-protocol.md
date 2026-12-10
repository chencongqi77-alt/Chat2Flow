# 文档处理协议 v1

生产 Compose 为 Java 和 KESearch 同时设置 `JAVACAM_TASK_TRANSPORT=rabbit`。上传、馆藏按需解析、综述导图、研究演进、用户提交的中文摘要使用 RabbitMQ。短时读取、翻译、图表和 PageIndex 继续调用受 worker token 保护的 REST 接口。聊天和个人工作台继续使用它们各自的 MySQL 任务、租约和条件提交。用户挑选目录方案时只改变工作台业务状态。

## 命令、结果和授权

机器契约见 [document-task-v1.schema.json](../contracts/document-task-v1.schema.json)。应用接收长度上限为 4096 字节。消息含输入标识、输入和流程版本、attempt、状态和阶段。文档命令的标识均为 32 位小写十六进制。私有 PDF 版本使用 SHA-256。公共 PDF 在首次下载前使用 `catalog:<documentId>`，worker 核对固定来源、馆藏修订及 UUID，再将取得的 PDF 的 SHA 传给依赖任务。后续导图、演进和摘要使用实际 PDF SHA。导图的输入版本覆盖引用和流程配方，演进绑定对应导图版本，摘要绑定模型和部署配置。Java 以文档、操作、输入版本和流程版本生成稳定的任务 ID。

Java 在认证、CSRF 和资源授权后登记任务。每个文档最近的 100 个任务可从 `GET /api/jobs/{id}/tasks` 读取，沿用该文档的账号隔离和下架检查。成功结果的 `artifactRef` 必须等于 `<documentId>/publications/<taskId>/<attempt>.json`。Java 在同目录查找原子发布的 `<attempt>.artifact.json` 快照并核验文件类型、路径、原件和快照的 SHA-256 以及流水线版本。前端继续通过受权的文档接口读取内容。

TaskRelay 接收消息后调用 TaskPublicationVerifier，在事务外先验证结果字段、阶段与后继操作，再检查回执、快照和原件摘要。包括公共首次解析在内，后继任务的文档 SHA-256 必须等于回执中已核实的 SHA-256。结构非法的消息进入死信。结构有效而摘要不符时，TaskCoordinator 在核对任务和 attempt 后提交 `failed / STALE_INPUT`。[校验器](../backend/src/main/java/org/javacam/processing/TaskPublicationVerifier.java)

在 Rabbit 模式下，即使磁盘上已有 reader，当前解析尚未成功时列表和详情也隐藏 reader，直接请求 reader 返回 409。账号有权访问且同版解析已失败时，`POST /api/jobs/{id}/retry` 返回 202。在行锁下递增 attempt 并登记 outbox，worker 重用现有 reader，按新 attempt 发布独立快照。成功后的再次重试返回 409。原始 PDF 仍按归属提供。摘要失败可继续阅读已发布的正文。[正式栈验收](report-evidence.md)

## 持久化和恢复

1. Java 在同一 MySQL 事务中写入 `processing_task` 和 `processing_outbox`。上传同时登记所有者。临时目录原子改名之前，上传事件保存在未来的可投递时间。改名后释放事件。进程在中途退出时，后台从数据库恢复并完成改名。缺失的原件单独延后检查，其他文档可继续处理。
2. 事务提交唤醒 Java relay。它向持久化队列发送带持久化标志和 mandatory 路由要求的消息，在收到 publisher confirm 并排除 basic.return 后记录发送时间。确认与写回间退出可能产生重复投递。Java 不在数据库事务内等待网络确认。
3. Python 以每消费者 prefetch 1 接收四个分类队列。它在持久卷的 `workspace/.task-inbox.sqlite` 提交命令后才确认原消息。SQLite WAL 和上游文件系统工作区锁保证单个工作区只有一个执行实例。每类有一个领取线程。进程启动时恢复运行中的记录，重用本地已发表的 reader、导图、演进检查点或成功摘要。相同 ID 和 attempt 的不同内容会被拒绝。已完成任务重复到达时只重新发布保存的终态事件。
4. 计算成功后，worker 先保存独立快照和回执，再在一个 SQLite 事务内写执行终态与结果发件箱。文件发布中断可从上游完整产物恢复。Python 在 broker 确认结果持久化后移除发件箱记录。Java 在 MySQL 事务提交后确认结果消息。消费端校验输入绑定和 attempt，终态拒绝迟到的 running 或其他终态覆盖。一次事务同时登记成功解析后需要的导图，以及成功导图后需要的演进。
5. 可恢复错误创建递增 attempt，并在 3 秒、15 秒后最多自动重试两次。每个 attempt 最多启动三次计算，限制连续进程中断造成的重复调用。确定的输入错误、旧版本或用尽重试的结果进入 `chat2flow.v1.dead`。不符合契约的投递经队列死信策略进入同一队列。操作员可在内网用 RabbitMQ 管理工具检查。授权用户使用既有 POST retry、survey-map、evolution-notes 或 summary 入口发起人工重试，成功结果仍受版本约束。外部提供商已收到请求、而本地尚未保存响应时，重启可能再次调用提供商。
6. 发布失败时保留数据库记录，两端连接重试间隔上限 30 秒。业务数据库或 broker 永久丢失、共享卷损坏需从同一备份恢复。已发送 outbox、worker 终态和快照随任务历史保留。部署需给这些数据预留空间。Python `/health` 在 Rabbit 模式检查连接及执行线程，独立管理端口提供请求、模型耗时、入队至领取时间、执行耗时与状态计数。

MySQL 状态为 `queued → running → succeeded/failed`。瞬时错误可转为 `retrying → running`，新 attempt 拒绝旧结果。文档老接口仍使用 `queued/running/ready/failed` 和现有阶段。列表在归属筛选后用一次批量查询套用与详情一致的状态。Python 已写出 reader 而 Java 正在验证的窗口内，解析状态仍为待处理或运行中。摘要失败保留原 reader，列表与详情按实际 PDF 版本匹配摘要。待发布上传的占位详情也会核对 SQL 终态。预安装演示成果、旧无消息任务可直接读取。执行日志、`job.json` 和 SQLite 用于计算恢复。Java 启用 broker 时只对尚未采用消息任务的历史记录同步旧文件状态。

## 开发、升级和复现

开发脚本使用 `local`，继续运行固定上游的内存调度与原有持久化恢复规则。相同工作区的两端应使用相同模式。切换模式前停止新提交，等待任务和两个 outbox 清空，备份 MySQL、Rabbit 卷和整个工作区（包含 SQLite WAL）。新建表使用幂等 DDL，升级保留旧记录和目录。回退到原版本前先排空 broker 工作；未完成任务应恢复同一时间的整组备份继续处理。安装或更新演示数据应在 worker 停机时进行，启动时重建仅含已验证公共馆藏的引用索引。

在独立离线部署上执行故障验收。参数指向可中断的测试项目。该命令会暂停该项目的 broker，并强制终止及重启该项目的 Java 和 worker。

```sh
python3 -m pip install jsonschema==4.25.1
python3 scripts/test-task-delivery.py --base http://127.0.0.1:32000 --fault-project chat2flow-ci --output task-delivery.json
```

脚本用生成的标准 PDF 验证解析到演进的完整链路，在正在处理真实多页 PDF 时终止 worker，检查重启领取次数及完成状态。它验证同一命令重复两次、迟到事件、非法引用和六条跨语言实际消息的 schema。SQLite 恢复、发布中断和模型调用复用另见 `test_task_transport.py`，MySQL 回滚、状态机、有限重试与死信记录见 `TaskCoordinatorTest`。这些离线用例使用合成文本或受控模型响应，付费提供商的在线返回质量需另行验证。

开发模式可配置 `DEV_TASK_TRANSPORT=rabbit`，由 dev.sh 同时启动 broker 并将 Java 与 Python 切换到生产协议。默认 local 沿用本地开发执行机制。切换前排空旧队列并停止当前栈。正式部署由 Compose 强制使用 rabbit。
