# 性能对照实验

基线为 `30237734e0925533b8e8106096dac340cfe434d3`，候选为同仓库本次工作树。2026-12-09 在同一台 Intel Core Ultra 5 125H、18 逻辑 CPU 主机测试。Docker Engine 29.6.1，可用内存约 15.43 GiB；Compose 5.3.0，开发构建使用 JDK 21 和 Node 24。基线与候选的运行目录、端口、业务库及测试账号独立。对照组均保留鉴权、CSRF、结果版本复核及原模型配置语义。

| 实验 | 条件 | 基线 | 候选 |
|---|---|---:|---:|
| 长对话轮询 P95 | 120 轮、5 并发、40 请求 | 79.39 ms | 23.34 ms |
| 状态正文大小 | 1 轮 / 120 轮 | 1,230 / 125,823 B | 87 / 87 B |
| 稳定 PDF 打开次数 | 同一篇、40 次串行轮询 | 40 | 0 |
| 公共馆藏首页 SELECT | 热数据、40 请求 | 200 | 0 |
| 引用发布事务 | 8 组，每组 5 个并发读取 | 24 次 | 8 次 |
| 引用发布事务 P95 | 同一文档和书目输入 | 206.86 ms | 113.97 ms |
| Python 状态处理 P95 | 500 个公共读本、100 次热读 | 33.606 ms | 0.135 ms |
| Python 版本检查 P95 | 8 MiB 文件、100 次热查 | 9.090 ms | 0.007 ms |
| 阅读器 PDF 请求 / 实例创建 | 真实 PDF，30 轮三视图切换 | 31 / 31 | 1 / 1 |
| 切回原文可用 P95 | 同一浏览器、视口和固定响应 | 517.0 ms | 55.2 ms |
| 解析→导图→演进中位耗时 | 16 个相同离线小任务，串行，轮询 200 ms | 0.295 s | 0.284 s |
| 模型最大同时调用 | 10 并发，固定受控响应 | 10 | 4 |
| 开发重复构建中位总耗时 | 依赖已缓存、5 组交叉次序、Java 打包及前端构建 | 18.230 s | 8.566 s |

**馆藏和引用。** 基线已有馆藏导入指纹和下架处理，本次保留。MySQL 8.4.13 在真实 1,194 条馆藏元数据副本上执行 `EXPLAIN ANALYZE`。命中新增排序索引的默认馆藏查询只需查读 20 行，基线查读 1,194 行。SQL P95 从 1.260 ms 降至 0.054 ms。Redis 冷分类树和冷首页各 15 次，候选 P95 分别为 63.88 ms 和 78.79 ms。冷组逐次驱逐测试 key，数据库页仍已预热。含主动驱逐和停机窗口的计数为 242 次命中、44 次装载。实际停止 Redis 后的 12 次读取全部得到相同结果。候选引用事务采样窗口有 191 次连接获取，累计等待 134.55 ms。原版未提供同口径的池计时。[方法、分并发 P50/P95、吞吐和 SQL 计数](experiments/backend.md) · [基线样本](experiments/backend-baseline.json) · [候选样本](experiments/backend-candidate.json) · [执行计划](experiments/backend-indexes.json)

**阅读器。** 实验加载 `2604.15951v2.pdf` 的真实 2,878,248 字节，用同版 demo 的导图、演进和解读设置网络响应，浏览器运行实际 WASM/PDF 渲染。首次和末轮主线程 JS 堆分别为基线 15.13→20.22 MiB，候选 16.49→17.71 MiB。候选演进页 P50 从 8.45 ms 变为 8.85 ms，P95 从 20.1 ms 变为 19.7 ms。主线程堆采样未覆盖 WASM、GPU 和独立 worker 内存。[浏览器口径与复现](experiments/frontend.md) · [基线逐次结果](experiments/frontend-baseline.json) · [候选逐次结果](experiments/frontend-after.json)

**任务。** 初版消息中继使用定时轮询，五个小任务的端到端中位耗时达到 2.356 s。改为事务提交唤醒、Rabbit 推送和持久领取，重新执行了对照。200 ms 的客户端轮询粒度和共享主机负载限制了小差异的解释。引入消息的收益由中断、重复和迟到结果的恢复验证给出。模型槽限制的实验确实降低了峰值并发，也增加了等待。在线供应商的耗时另列。[队列、文档哈希和并发详细实验](experiments/worker.md) · [中间版本数据](performance/task-delivery-polling.json) · [正常与故障样本](performance/task-delivery-after.json) · [正式 Compose 重验](experiments/compose-faults.json) · [故障恢复后实际排队及执行指标](experiments/worker-metrics.json)

**构建与启动。** 两个独立临时检出分别执行旧版和新版的真实构建命令，Java 每次打包并执行默认测试，前端每次进行类型检查及生产构建。无构建产物但有依赖下载缓存时，Java / 前端分别耗时 12.200 / 8.776 s 和 11.024 / 8.061 s。重复组保留文件，旧版每次 clean 与 npm ci，新版复用已编译产物及锁文件对应的依赖。正式模式在已具备镜像依赖的空业务卷上首次 up 到所有服务就绪为 73.55 s（含增量构建与初始化）。同一组九个服务保留卷、关闭再启动三次，分别为 45.267、40.381、40.121 s。末次就绪采样中 Java 为 391.9 MiB、Python 为 54.22 MiB、MySQL 为 438.9 MiB、RabbitMQ 为 99.3 MiB。基线使用宿主 Java/Vite，未提供 Nginx 生产栈，生产启动数据独立列出。首次拉取所有基础镜像的公网耗时没有统一可比值；初次 Web 构建曾因 npm 连接重置失败，复用已验证下载缓存后成功。[开发构建原始数据](experiments/dev-build.json) · [启动时间和各容器内存](experiments/deployment.json)

四个应用镜像各重建一次。已有基础镜像，强制重跑安装层时总耗时 896.096 s，其中 PageIndex 的 pip 安装层耗时 865.3 s，期间实际访问了包源。紧接着复用镜像层构建耗时 9.148 s。这两次各一个样本，公网下载速度会影响首次重建。[镜像构建命令及计时](experiments/docker-build.json)

**在线抽样。** 使用当前配置的提供商和隔离数据。三条固定短句翻译均返回 HTTP 200，耗时 0.505、0.645、0.489 s。一条绑定公开演示读本章节的聊天从提交到终态为 5.278 s，返回 2 个原文引用。另有一次真实图表分析与缓存复用验证。MinerU 提交仓库测试 PDF 后，首次取回失败并保留已上传回执，下一次复用原批次和宿主机受限通道，生成 4 个章节。这些样本只验证调用链，不用于推断模型质量或本地性能提升。[翻译](experiments/online-translation.json) · [聊天](experiments/online-chat.json) · [图表](experiments/online-figure.json) · [MinerU 恢复](experiments/online-mineru.json)

## 复现

Java/SQL 实验依赖 Linux、Python requests 和可操作的隔离 MySQL/Redis。阅读器实验需要三份随库 demo 和锁定的上游。Python 微基准仅需构建好的服务镜像。具体参数和输入生成步骤见上述三份分项实验。

```bash
python3 scripts/benchmark-build.py --rounds 5 --output /tmp/chat2flow-build.json
# 对允许停止的专用项目做重启实验；按部署文档设置其运行目录和配置。
COMPOSE_PROFILES=pageindex,monitoring python3 scripts/performance/deployment.py \
  --project chat2flow-accept --web http://127.0.0.1:5173 --rounds 3 --output /tmp/chat2flow-start.json
```

各处 P95 均为该场景规定样本和并发下的观测。公共读本索引微基准、基于 HTTP 的业务测试、真实浏览器和在线供应商测试覆盖不同层次，不能累加。
