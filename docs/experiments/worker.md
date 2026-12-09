# Python 计算与任务投递实验

2026-12-09，在同一主机对照 Git 基线 `30237734e0925533b8e8106096dac340cfe434d3` 与工作区候选版本。实验使用独立目录、数据库、端口、broker 和离线输入。所有时间均为墙钟经过时间。原始样本在 [performance 目录](../performance/)。

## 公共引用索引

在临时目录生成 10、100、500 个带合法馆藏 UUID 和修订的 reader。初始化工作区、对目标文档预热一次，串行调用 `WorkbenchStore.read_job` 100 次。两个版本使用相同文件布局、空书目和本地模式。仅测量常规状态处理，HTTP、模型、导图和引用网络核查均不参与。

| 公共读本数 | 基线 P50 ms | 基线 P95 ms | 候选 P50 ms | 候选 P95 ms |
|---:|---:|---:|---:|---:|
| 10 | 0.354 | 0.738 | 0.027 | 0.044 |
| 100 | 4.163 | 7.338 | 0.027 | 0.066 |
| 500 | 22.633 | 33.606 | 0.050 | 0.135 |

基线在每次有效状态读取时重新验证公共作业身份并对相关 reader 执行文件状态查询。候选在启动和 reader 发布时更新公共文件索引，在锁内读取排除自身的公共版本。后台真正需要补全引用时才复制对应的公共输入列表。私有上传始终不进入索引。新旧位置发生的补全、重试及下架仍有旧测试覆盖。

## 文档 SHA-256

在一个新的临时目录生成同一份 8 MiB 文件，记录第一次计算和 100 次稳定文件检查。两组都在写完测试文件后立即开始，第一次包含 Python 应用缓存填充，内核页缓存可能已热。稳定文件的近似 P95 使用排序样本的第 95 个值。

| 文件检查 | 基线 | 候选 |
|---|---:|---:|
| 首次读取 ms | 6.580 | 7.530 |
| 重复检查 P95 ms | 9.090 | 0.007 |

两组 SHA 完全一致。候选校验设备号、inode、文件长度和 ctime，初次计算还检查打开的文件描述符。回归用例验证文件被等长改写、且 mtime 被改回原值时仍能检测到新内容。

## 文档任务与故障

相同 JDK 21.0.13.1、Java 堆 48–320 MiB、Python 容器环境与 MySQL 8.4 分别运行两版应用。基线使用单独的 MySQL、隔离目录和本机工作队列。候选使用单独的 MySQL、隔离目录、RabbitMQ、SQLite 持久交接、结果发件箱和独立产物快照。未配置模型 key。每次通过同一登录用户新建一份相同的单页 PDF，并等待解析、导图和演进可读，采样间隔 200 ms。候选还读取 MySQL 任务状态验证三步成功。

| 模式 | 串行任务数 | 成功数 | 端到端中位秒 | 最大秒 |
|---|---:|---:|---:|---:|
| 基线 | 16 | 16 | 0.295 | 0.354 |
| 初版持久交接，定时轮询发送 | 5 | 5 | 2.356 | 3.839 |
| 最终持久交接，提交唤醒和 broker 推送 | 16 | 16 | 0.284 | 0.414 |

第一轮消息实现测出了小文档新增的调度等待。随后保留事务、持久化、手工确认和版本复核，改为提交后唤醒 relay、broker 推送、SQLite 提交后唤醒计算线程，并让消息工作线程直接执行已有的导图和演进构建器。最终首次样本仍计入应用预热和共享主机负载。轮询粒度足以掩盖小任务的部分计算耗时。这些数据没有衡量生产模型服务的速度。另用公共论文 `2404.00938` 的 69,973 字节真实原件检验了首次打开、解析、导图、演进以及 4 个阅读章节，三类任务均在第一次 attempt 成功。原始结果见 [public-parse.json](../performance/public-parse.json)。

故障组在暂停 Rabbit 后上传，确认任务已持久化，再强制结束 Java，恢复服务后重新登录。另一组在 175 页 PDF 被实际领取后强制结束 worker，重启后记录两次领取、一次终态。随后重放命令两次及迟到进度，原始任务的领取次数未增加，业务状态保持完成。含越界路径的命令进入死信队列。测试还用共享 JSON Schema 校验实际收发的三条命令和三条终态。单元用例单独验证冻结的模型回复、发布中断、SQL 回滚、损坏文件、过期 attempt 和人工重试。完整命令见 [任务协议](../task-protocol.md)。

对另一份真实馆藏 PDF，先直接调用受 token 保护的 worker 以重现公共目录已登记、Java 事务尚未提交的中断窗口。确认 MySQL 任务数为零后，通过原阅读书签 GET 重新打开，三种任务均完成。见 [恢复记录](../performance/orphaned-public-job.json)。

在最终 Compose Web 入口上传新的合成 PDF，提交者的任务列表和详情在状态、阶段及三项产物可用字段上全部相同。另一账号的列表没有该项，详情返回 404。独立 MySQL 测试在同一个 JDBC 连接上读取 `Com_select` 计数，四个可见文档的状态投影共执行一条 SELECT，覆盖已完成 worker 文件早于业务提交、摘要失败和版本变更。四个线程重复投递同一失败事件只产生一次有效状态迁移。见 [HTTP 检查结果](task-list.json)。

## 模型并发边界

使用真实的模型调用适配器，替换其网络传输为固定等待 20 ms 的离线函数，分别以 1、5、10 个客户端线程发起 40 次调用。候选使用默认 `MODEL_CONCURRENCY=4`。记录传输层同时活跃的调用数和全部请求总耗时。

| 客户端并发 | 原峰值 | 现峰值 | 原总秒 | 现总秒 |
|---:|---:|---:|---:|---:|
| 1 | 1 | 1 | 0.820 | 0.815 |
| 5 | 5 | 4 | 0.166 | 0.206 |
| 10 | 10 | 4 | 0.088 | 0.205 |

降低同时调用的峰值增加了并发请求的等待时间。生产指标从等待模型名额之前开始计时。这个实验验证本进程的并发上限，供应商配额与生成质量仍取决于部署配置。原始样本见 [基线](../performance/provider-limit-before.json) 与 [候选](../performance/provider-limit-after.json)。

## 复现

以下命令使用部署构建的 worker 镜像和仓库脚本，抽取基线时只读取服务源码。脚本测量用的文件在临时目录，对照两组均可断网运行。

```sh
base_dir=$(mktemp -d)
git archive 30237734e0925533b8e8106096dac340cfe434d3 services/kesearch | tar -x -C "$base_dir"
worker_image=$(scripts/prod.sh compose images -q kesearch)
for src in "$base_dir/services/kesearch" "$PWD/services/kesearch"; do
  for test in public-status document-digest provider-limit; do
    docker run --rm --network none -v "$src:/src:ro" -v "$PWD/scripts/performance:/bench:ro" \
      -e PYTHONPATH=/src "$worker_image" python "/bench/$test.py"
  done
done
python3 scripts/test-task-delivery.py --base http://127.0.0.1:18410 --samples 16 --output baseline.json
python3 scripts/test-task-delivery.py --base http://127.0.0.1:18400 --samples 16 --fault-project c2f-fault --output candidate.json
```

最后两条命令中的端口和项目名指向各自的隔离实例。仅对允许中断的候选实例使用 `--fault-project`。脚本自行创建一次性测试账号。
