# 阅读器切换实验与前端验收

2026-12-09 在同一台机器上构建了基线 `30237734e0925533b8e8106096dac340cfe434d3` 和当前工作树的生产前端。两者使用各自的 npm 锁文件、Node 24.22.1、Chromium 159.0.8154.6、1360 × 900 视口和单浏览器标签。每个版本单独启动回环静态服务器、全新浏览器和会话。

## 数据和测量

浏览器实际打开 `2604.15951v2.pdf`（2,878,248 字节），使用同版 demo ZIP 中的综述导图、演进快照和概览解读。Playwright 在网络层提供固定响应，简化了章节、引用和书目输入，模型与后端耗时均不计入。浏览器仍运行真实的 React / EmbedPDF / WASM 渲染，按原页面按钮循环切换「综述导图 → 研究演进 → 原文阅读」30 轮，每轮三次点击。首次打开原文单独预热，第一轮图谱包含按需加载成本。每组 30 个观测值，P50 取中位数，P95 取第 29 个顺序统计量。

计时从页面捕获到标签点击事件开始，到目标可见的首次动画帧检查结束。原文还要求文档状态就绪、PDF 填图中的至少一张有效页面图像完成解码。网络计数统计浏览器发出的 API 请求，播放器计数按就绪的 DOM 元素身份去重。每轮末尾通过 Chrome DevTools Protocol 请求 GC，读取主线程运行时的已用 JS 堆。采样未覆盖 WASM、工作线程、显存和整个进程的常驻内存。该实验没有独占宿主机 CPU，毫秒数据会随机器负载变动。

| 指标 | 基线 | 当前 |
| --- | ---: | ---: |
| 原文 P50 / P95（ms） | 377.60 / 517.0 | 28.75 / 55.2 |
| 导图 P50 / P95（ms） | 45.80 / 74.8 | 40.80 / 69.6 |
| 演进 P50 / P95（ms） | 8.45 / 20.1 | 8.85 / 19.7 |
| PDF 请求 / 就绪播放器实例 | 31 / 31 | 1 / 1 |
| PDF 响应体合计（字节） | 89,225,688 | 2,878,248 |
| 导图 / 演进书目 / 演进快照请求 | 30 / 30 / 30 | 1 / 1 / 1 |
| 全部 API 请求（含会话） | 143 | 12 |
| 首轮 / 末轮 / 峰值主线程已用堆（MiB） | 15.13 / 20.22 / 21.25 | 16.49 / 17.71 / 17.71 |

阅读器只保留当前文档的一个已访问 PDF 实例，切换文档或离开阅读页时卸载。第一次读完三个标签后，当前版本占用的主线程堆高出约 1.36 MiB。图谱和演进页继续按需加载。就绪且带版本的导图短期复用 30 秒，重新读取直接访问服务。演进数据以导图版本隔离，架构解读仅缓存有有效证据的成功回复，每篇限 24 个选区。用户退出或身份变化会重新校验会话并重载页面。聊天消息、附件和未发送草稿保留在当前阅读组件的内存中。

原始结果保留了每个标签的逐次观测、API 次数和每轮主线程堆占用。[基线 JSON](frontend-baseline.json) · [当前 JSON](frontend-after.json)

## 复现

先按主 README 准备 Node、固定上游资源和三篇演示读本。脚本将两个前端复制到临时目录，分别锁定安装、检查 TypeScript、构建及运行。实验仅读取工作区的演示文件，没有数据库依赖。

```bash
source scripts/env.sh
use_tools
# 本项目的 WSL 环境若使用随附的 Playwright 动态库
if [[ -d "$HOME/.local/share/java-cam/playwright-libs/usr/lib/x86_64-linux-gnu" ]]; then
  export LD_LIBRARY_PATH="$HOME/.local/share/java-cam/playwright-libs/usr/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
fi
frontend/benchmarks/compare-reader.sh /tmp/chat2flow-reader-results 30
```

## 页面和契约验证

正式构建只有 `dist/index.html`。会话门禁和业务视图共用一个 React 根。应用支持 `/explore`、`/account`、`/workbenches/:id`、`/reader/:jobId`、旧查询参数及 `/reader.html` 书签。React 管理上传、综述记录、进度、失败重连、面包屑、阅读标签与文档切换。Vite 开发服务器提供 `/fixtures/integration.html` 给原有联调测试。原三个 HTML、阅读导航跨 DOM 搬移和阅读器额外的 React 根的替代实现均在正常业务入口使用。Dagre 只在联调样本使用，已移至开发依赖。

- 登录前包括新路径、旧书签和联调 fixture 在内的访问只读取会话。原来的跨标签登出和深链接恢复用例继续执行。
- 单入口回归检查 `performance.timeOrigin`、播放器 DOM 身份和请求数。切换标签保留 PDF，进入知识地图在同一页面卸载播放器，再浏览器后退恢复指定物理页。
- 打开对话先取最新 25 轮，按钮按游标加载更早消息。每轮提交仅返回新增的一对消息。等待时只访问状态，间隔从 0.8 秒退避到最多 5 秒，终态按游标读取并按消息 ID 合并。轮次可从不同标签并发更新。切换会话会取消未完成的读取和轮询。
- 更新的聊天夹具检验增量参数、定长状态读取、终态增量请求、附件、章节和旧历史分页。后端鉴权、实际 SQL 与幂等另见后端验收。
- 领域分类图的适应视图将首篇论文放在画布上缘。旧拖动测试同时触发 React Flow 40px 边缘自动平移，在 4 次重复中 1 次出现 4.95px 偏差。测试现在模拟用户先平移 80px 并验证画布位移，再拖动同一首篇论文，继续校验原 2px 误差和连线变化。独立重复 4 次均通过。

截图来自同一架构解读用例。1360 × 900 的桌面布局展示中央导图和右侧原文依据，390 × 844 的手机布局单独展示阅读辅助，窄屏综述记录按钮保留辅助名称并只显示图标。状态查询暂时返回 503 后的重连用例额外验证，错误清除后同一 PDF 实例和未发送的草稿均保留。[桌面截图](frontend-desktop.png) · [手机截图](frontend-mobile.png)

对隔离开发栈完整执行 `scripts/test.sh --workers=3 --reporter=line,json`。最终 Playwright 74/74 通过，总耗时 84.03 秒，0 失败、0 跳过、0 重试。三篇预装演示读本均通过。正式 Nginx 入口另验证三演示与聊天组 4 项，以及旧深链接、登录恢复和 PDF 实例复用。[逐项浏览器结果](frontend-acceptance.json) · [整体验收报告](../refactoring-report.md)

### 恢复原始测试输入

首轮有 3 项因缺少基础模型综述缓存跳过。重新处理 `2302.09419v3.pdf` 时，用同一原件生成两份真实产物。需要 PDF 第 5 页正文坐标的用例从业务 API 读取 MinerU 产物。原有的两个时间轴用例会从磁盘加载含 word2vec 的分类图，并拦截图谱、解读接口；它们读取同一原件的离线分类图，真实演进书目仍来自 API。两种方式认出的引用 12 均是同一篇论文，输入 SHA-256 一致。解析器选取的图节点集合有差异。没有修改这三项用例的定位、链接或交互断言。另一项既有 PDF 网络夹具改在拦截前读取已鉴权的样本响应，避免用例结束时 Playwright 已释放响应。[两套产物和核对结果](foundation-reading.json)

完整复验还使用 `2312.10997` 的已发布 RAG 读本和 DOI `10.1109/access.2024.3365742` 的 Crossref 公开书目快照。三篇随库 demo 可在离线轻量检出上直接使用。要复现全部历史样本，在隔离验收实例安装这些公开读本和书目，或通过原馆藏入口用已配置的 MinerU 生成带版面坐标的读本。停止写入后复制公共发布目录时，保留文档 ID、PDF、reader、图谱、章节和已校验的计算产物。离线分类夹具可在同一仓库根目录下单独重建。

```bash
fixture_dir=$(mktemp -d)
# 使用本机交付实例构建的 worker 镜像；需要对应论文原件在 SurveyLibrary/papers 中。
docker run --rm --network none --user "$(id -u):$(id -g)" \
  -v "$fixture_dir:/fixture" -v "$PWD/data/SurveyLibrary:/survey-library:ro" \
  -v "$PWD/scripts/prepare-reading-fixture.py:/app/prepare-reading-fixture.py:ro" \
  chat2flow-production-kesearch python /app/prepare-reading-fixture.py \
  --paper 2302.09419 --workspace /fixture/workspace
# 保持已配置的隔离数据库、运行目录、端口；DATA_DIR 仅指定浏览器的公共分类夹具来源。
DATA_DIR="$fixture_dir" ./scripts/test.sh --workers=3
```
