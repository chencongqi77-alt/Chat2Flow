# Chat2Flow · 综述工作台与知识地图

Chat2Flow 是一个在本机运行的论文阅读工作台。你可以从大语言模型知识地图浏览馆藏综述，在个人中心用自己的清单创建工作台，也可以上传 PDF 精读单篇综述。阅读器将论文中的分类、代表文献和证据页组织在同一张可交互的导图中。

精读时，可以把原文、图表和自己的想法写进同一份[阅读笔记](#pdf-阅读与双链笔记)，从笔记跳回证据页，再导出到 Obsidian。摘录、写作和导出无需配置模型密钥。

## 正式部署与验收报告

正式环境使用 Nginx、Spring Boot、MySQL、Redis、RabbitMQ 和 KESearch。先按下节完成轻量检出，再运行以下命令。宿主只需 Docker、Compose 和脚本工具。使用原开发环境的数据时先停止开发模式。

```bash
./scripts/prod.sh init
COMPOSE_PROFILES=pageindex,monitoring ./scripts/prod.sh up
./scripts/prod.sh status
```

[架构与模块边界](docs/architecture.md) · [任务协议](docs/task-protocol.md) · [部署、备份与恢复](docs/deployment.md) · [性能对照](docs/performance-report.md) · [最终验收与第六章结果表](docs/report-evidence.md) · [历史重构验收](docs/refactoring-report.md)

## 快速开始

在 Linux 或 WSL 的 Bash 中准备 JDK 21、Node.js 24 LTS（24.22.1 或更高的 24.x 版本）、npm、Python 3、Git、curl 和 util-linux。Docker Engine 需已运行，Docker Compose 需支持 BuildKit 的 `additional_contexts` 和 `up --wait`。Java 使用仓库中的 Maven Wrapper，两个 Python 服务通过 Docker 构建。

完整克隆包含 1,192 份馆藏 PDF。只需运行平台和给报告截图时，可以轻量检出源码、整库题录、三个演示读本及其阅读结果。

```bash
git clone --depth=1 --filter=blob:none --no-checkout https://github.com/chencongqi77-alt/Chat2Flow.git
cd Chat2Flow
git sparse-checkout set --no-cone --stdin <<'EOF'
/*
!/data/*
/data/.gitkeep
/data/SurveyLibrary/README.md
/data/SurveyLibrary/index.json
/data/SurveyLibrary/taxonomy.json
/data/SurveyLibrary/manifest.tsv
/data/SurveyLibrary/demo-readings/
/data/SurveyLibrary/papers/2604.15951v2.pdf
/data/SurveyLibrary/papers/2311.05232v2.pdf
/data/SurveyLibrary/papers/2601.17717v3.pdf
EOF
git checkout main
```

首次启动时，从仓库根目录运行以下命令。下载上游依赖和镜像需要联网。如果之前用了旧版轻量检出，更新代码后首次启动时也会从 Git 补齐这三篇的演示文件。启动脚本在 `data/dev/local-config` 中自动保存本机随机数据库密码并安装三个演示读本，无需创建 `.env` 或填写 API 密钥。

```bash
./scripts/fetch-python-refs.sh
./scripts/dev.sh up
```

登录后，在阅读器顶部的「综述记录」中可打开以下三篇已缓存的论文。每篇都包含 PDF、已解析目录、综述导图、研究演进和已生成的架构解读。[打开阅读器](http://127.0.0.1:5173/reader.html)

| 演示读本 | PDF |
| --- | --- |
| Integrating Graphs, Large Language Models, and Agents: Reasoning and Retrieval | `2604.15951v2.pdf` |
| A Survey on Hallucination in Large Language Models: Principles, Taxonomy, Challenges, and Open Questions | `2311.05232v2.pdf` |
| A Survey on Evaluating Quality and Trustworthiness in LLM-Generated Data | `2601.17717v3.pdf` |

也可以从知识地图浏览整库题录，或上传文字型 PDF，用本地文本层和书签解析章节。轻量检出后，首次打开其余馆藏 PDF 时会按需联网获取原文。生成新的模型解读、翻译或 AI 对话需要配置阿里云。需要启用 PageIndex 时运行 `./scripts/dev.sh up --pageindex`。[知识地图](http://127.0.0.1:5173/) · [论文上传与阅读](http://127.0.0.1:5173/reader.html)

知识地图右栏的「高频引用文献」列出当前范围内被最多馆藏综述引用的前 20 项，点击题名在新标签页打开 arXiv、DOI 或其他来源，缺少直达链接时按题名检索。点击引用篇数可查看引用它的综述。首页统计全馆，领域和子主题按各自收录范围统计，同一综述对同一文献只计一次。

引用数据来自 2026-12-09 的书目导出，按导出中的合并文献 ID 去重，仅收录公开条目。后端启动时按快照指纹同步到独立的 MySQL 表，榜单只统计在架综述。更新同格式导出时，运行 `python3 scripts/prepare-citation-index.py <导出目录>`，重新构建并启动后端即可。

```bash
./scripts/dev.sh status
./scripts/dev.sh down
```

`status` 显示 Chat2Flow 服务状态。`down` 停止进程和容器，已解析的论文及数据库在下次启动时可继续使用。

轻量检出后，运行 `git sparse-checkout disable` 即可从 GitHub 补齐全部 1,192 份馆藏原件。

## 配置模型与 PDF 解析

需要更改端口或配置在线服务时，运行 `./scripts/dev.sh init` 创建权限为 `0600` 的 `.env`。它沿用本机已生成的 MySQL 密码。编辑后重新运行启动命令，已有的 `.env` 会优先使用。阿里云和 MinerU 独立配置，密钥由 Chat2Flow 的 Python 服务读取。[配置模板](./.env.example)

| 配置项 | 用途 |
| --- | --- |
| `CHAT_ALIYUN_API_KEY` | 阅读对话专用的百炼密钥，覆盖查询改写、回答、简述和对话中的图片理解。留空时沿用 `ALIYUN_API_KEY`。只想给阅读器使用模型时，把专用密钥写入本机 `.env` 并将通用密钥留空。 |
| `ALIYUN_API_KEY` | 用于个人工作台语义目录、综述对话、综述导图的模型精读、摘要、翻译和图表解读。 |
| `ALIYUN_BASE_URL` | 填入与密钥对应的百炼兼容地址，通常以 `/compatible-mode/v1` 结尾。留空使用阿里云北京公共端点。 |
| `ALIYUN_MODEL` | 主模型 ID，模板预设 `qwen3.5-flash`。可改为自己工作空间中可调用、支持结构化输出的模型。 |
| `ALIYUN_TRANSLATION_MODEL`、`ALIYUN_FIGURE_MODEL` | 模板分别使用 `qwen-flash` 翻译、`qwen3.5-flash` 读图。显式留空时使用主模型。 |
| `JAVACAM_ONLINE_PROCESSING`、`KET_MINERU_API_TOKEN` | 默认值 `0` 使用本地 PDF 文本层。处理扫描件或提取版面图表时，设为 `1` 并填写自己的 MinerU Token。 |
| `MYSQL_PORT`、`KESEARCH_PORT`、`PAGEINDEX_PORT`、`BACKEND_PORT`、`FRONTEND_PORT` | 默认本机端口依次为 3307、8101、8102、8080 和 5173。 |

选择模型端点时按阿里云工作空间、地域及密钥类型核对地址。开启 MinerU 会将所选 PDF 提交给解析服务，启用模型精读会向阿里云发送相应的原文片段或图像。[百炼接入地址](https://help.aliyun.com/zh/model-studio/base-url) · [MinerU 接口文档](https://mineru.net/doc/docs/)

## 创建个人工作台

在个人中心选择「创建我的工作台」，填写名称、简介或整理要求，再提交公开 GitHub 清单或本地附件。导入综述条目后，Chat2Flow 会生成候选目录。选定一个方案后，系统按所选目录生成气泡图、主题树和导读。可用公开的计算机视觉综述清单体验这一流程。[CV-Surveys 清单](https://github.com/52CV/CV-Surveys)

工作台资源保存在当前账号下。点击文献节点可在侧栏查看题名、摘要及来源。希望阅读 PDF 原文时，可在个人中心的「精读综述」中上传文件。

## PDF 阅读与双链笔记

完整操作见 [PDF 阅读器与 Obsidian 双链笔记使用手册](docs/pdf-reader.md)。可以直接查看[如何引用另一篇笔记的具体摘录](docs/pdf-reader.md#建立双链)、[如何把图片和 PDF 一起带到 Obsidian](docs/pdf-reader.md#导出到-obsidian)以及[如何导回 Chat2Flow](docs/pdf-reader.md#导回-chat2flow)。

登录后，在「综述记录」打开一篇已解析的 PDF，选择「原文阅读」→「笔记」。初次体验可以打开 `2604.15951v2.pdf` 的第 2 页，框选上方图表，再摘录下方的一段文字。

### 从原文摘录

| 操作 | 效果 |
| --- | --- |
| 选中文字，点色块或「摘录」 | 生成带页码的摘录块。黄色、绿色、蓝色、粉色、紫色与原文标记同步。点「摘录并评论」可接着写想法。 |
| 点「区域摘录」后拖框 | 截取图表、公式或无法选中文字的区域。每次框选默认黄色，可在浮动工具条选色，也可点摘录块右下角的色点改色。 |
| 点选区工具条的荧光笔 | 仅在原文高亮。通过页边标记可以改色、移除，或转为正文摘录。 |
| 点摘录块或页码，或点 PDF 页边的笔记图标 | 在笔记和对应原文位置之间跳转。点「区域摘录」左侧的眼睛可隐藏或显示标记，笔记内容会保留。 |
| 切换「精读」和「常规」 | 在双栏和带目录的三栏之间切换。拖动分隔线调宽，双击恢复默认宽度。窄屏通过「阅读区」和「阅读辅助」切换。 |

### 整理和关联

首行一级标题用作笔记名。正文支持标题、粗体、斜体、列表、引用以及撤销和重做。左下角可选择「跟随光标」「跟随章节」或「追加到末尾」。在「笔记选项」中追加论文目录会启用按章节插入，未匹配到同名章节时摘录会放到末尾。也可以追加包含研究问题、核心方法、实验与结论、我的思考的精读模板。

输入 `[[` 选择已保存的笔记，或写下 `[[笔记名]]`。按住 Ctrl 或 ⌘ 点击双链即可跳转。「笔记选项」→「关联笔记」列出当前笔记链接到的文章和引用它的笔记。要引用一条具体证据，点摘录块右下角的色点，选择「复制块链接」，将形如 `[[图与大语言模型的融合#^ext-abc123]]` 的链接粘贴到另一篇笔记中。建议为各篇笔记使用不同的标题。

### 保存、下载和导入

编辑后会自动保存到当前账号，右下角显示「已保存」后即可离开。从「个人中心」→「我的笔记」按最近更新时间打开笔记。若看到「版本冲突」，先在当前编辑器导出备份，再点击「版本冲突」并确认载入另一窗口的修改。仅刷新会保留本标签页的同版草稿。

阅读器右上角的下载按钮和笔记卡片的「…」菜单都提供两种导出方式。

| 格式 | 内容和用法 |
| --- | --- |
| Markdown 文件 | 一份 `.md`，包含正文、文字摘录、页码、双链和内嵌的区域图片。图片较多时文件会较大。 |
| Obsidian 压缩包 | 每包一篇 Markdown 笔记、原始 PDF 和区域摘录用的 PNG 图片。将压缩包解压到同一 Obsidian 仓库即可查看图片、点击来源跳页。跨笔记双链需要把目标笔记也放入该仓库。 |

「我的笔记」→「导入笔记」可选择已精读的原文，导入 `.md`、`.markdown` 或只含一份 `.md` 的 ZIP。导入会追加到现有正文末尾，重复导入会重复追加。普通 Markdown 支持常用排版和双链。要恢复 Chat2Flow 摘录的颜色与位置，请保留文件内的摘录注释，并选择与导出时相同版本的 PDF。导入器只读取包内的 Markdown，不会把附件批量导入馆藏。

原文标记单独保存，原始 PDF 保持不变。仅高亮、未转为摘录的内容不会进入导出的笔记。区域图片依赖对应版本的 PDF，长期归档建议保留 Obsidian 压缩包。详见[笔记存储与接口](docs/architecture.md#阅读笔记)。

## 使用导图

PDF 解析完成后，工作器会在后台生成综述导图。打开「综述导图」时，处理中会显示进度状态，完成后显示导图。配置模型后，工作器会精读正文、组织概念、核对引文归属，并为可取得来源的代表文献补充研究细节。可恢复的作者总分类图提供分类和排列顺序。缺少总图时，工作器会利用章节结构和正文里的分类陈述建立分支。

由正文生成的导图先核对论文归属，再整理层级。只有一个子标题时会合并这一层，末级主题至少有一篇能定位到原文的论文。同级最多展示八个主题，超过时优先保留覆盖不同研究的分支。有明确上级的其余论文可直接在上级展开。完整章节仍可从左侧文章目录阅读。

原文阅读左侧的目录按章节编号和标题格式识别章节，过滤出版信息和通讯作者脚注。配置阿里云后，目录中难以判定的候选标题会连同页码和后续正文交给模型复核。

导图默认显示综述主题和一级分支。英文分类标题统一使用标题式大小写，保留 ChatGPT、LLM 等专名的拼写。点击节点可在阅读辅助栏查看完整标题和分类依据。

点击分类可展开下一级概念或关联文献，再点同一节点即可收起。作者在原图中标注了方法名时，文献卡片优先显示该方法名，完整题名可在卡片上查看。画布支持拖动、缩放和重置。在「综述导图」和「研究演进」之间切换时，阅读器保留所选分支与论文。

「研究演进」从综述主题和一级分支开始。点击一个主题，它会在树中展开下一级方向，下方的年份轴显示该主题的研究成果。综述根节点和经过的每一级都缩小保留，连线显示上下级关系。同级分支置灰，仍可直接点选。点击树上的上级节点可收回到那一层。两种视图共用点阵底板，同一研究方向在两图中沿用相同颜色。

演进树只收录已归入导图的文献。导图就绪后，后台分批根据论文与综述的证据撰写并校验中文解读。准备期间阅读器显示全篇进度。处理完成后一次性显示演进树，刷新或展开年份会复用已准备好的结果。遇到处理失败时可重新准备，已经核对的文献会被复用。证据不足的文献以来源条目保留，点开可查阅原论文题名、引句和出处。

原文明示概念首次提出时间时，树上显示对应年份和依据。其余分支标注本篇综述收录的最早相关文献年份，年份待考的成果单独列出。

两种视图共用右侧「架构解读」。每个主题或选中文献显示一段中文解读及其原文依据，可点击页码查阅 PDF。切换视图时会复用同一主题已核验的解读。生成失败时可以重试；如果资料不足，侧栏会提示可核对的情况。

## 在阅读器中对话

首次进入 Chat2Flow 时先登录或注册。直接打开论文书签也会先显示登录页，登录成功后继续打开该篇综述。在阅读器右侧「AI 对话」可新建对话或打开历史会话继续追问。聊天记录和图片按账号和综述保存。回复的数字引用可展开原文，点击页码即可定位到 PDF。

在输入框键入 `@` 搜索章节，或用加号选择「引用章节」。输入框底部的图片图标用于添加截图，也可以直接粘贴图片。每条消息支持引用最多四个章节、添加最多两张 2 MiB 以内的 PNG 或 JPEG 图片。

选中 PDF 中的一段文字，点「问 AI」，可直接发送或选择「生成简述」「解释概念」「对比方法」「提炼贡献」「分析局限」。回答按 Markdown 排版，数字引用可回到原文核对。「保存至笔记」会把这轮问答追加到当前论文的笔记。详见[划词提问与保存步骤](docs/pdf-reader.md#从选文提问到整理笔记)。

没有配置可用的对话模型或密钥时，文字问题可在本地检索最多四条原文摘录。生成式回答和图片解读需要模型。[对话链路与配置边界](docs/architecture.md#阅读器-ai-对话)说明了两种模式的区别。

## 项目结构

| 目录 | 内容 |
| --- | --- |
| [frontend](./frontend) | React、Vite、知识地图和 PDF 阅读器。 |
| [backend](./backend) | Spring Boot、MyBatis、馆藏、上传任务、访问控制和同源 API。 |
| [services/kesearch](./services/kesearch) | 论文解析、正文证据、阿里云模型调用与综述导图生成。 |
| [services/pageindex](./services/pageindex) | 按需建立本地物理页索引，供阅读器检索问答。 |
| [data/SurveyLibrary](./data/SurveyLibrary) | 整库题录、主题树、PDF 原件和校验清单。 |
| `reference/` | 本地上游工作树，由依赖脚本创建。 |
| [docs](./docs/upstream.md) | 上游依赖版本、馆藏来源及授权出处。 |
| [scripts](./scripts) | 依赖获取、启动停止和验收工具。 |

### 平台馆藏与账号数据

公共知识地图有 **1,194 条题录**，由 961 篇基础馆藏和 233 篇补录组成，覆盖 **12 个一级主题和 81 个二级主题**。其中 **1,192 篇**的 PDF 统一存放在 `data/SurveyLibrary/papers/`。其余 **2 篇**可通过题录中的来源页查看，分别是社会推理游戏中的大模型社会智能综述和混合推理系统综述。 [整库索引](./data/SurveyLibrary/index.json) · [主题分类](./data/SurveyLibrary/taxonomy.json) · [PDF 校验清单](./data/SurveyLibrary/manifest.tsv)

阅读服务只读挂载 `data/SurveyLibrary/`。首次精读时，服务优先从本地馆藏复制 PDF 到阅读任务目录，再进行解析。轻量检出时，服务可从题录记录的 PDF 来源或公开 GitHub 馆藏按需获取原文。完成原件检出后，从仓库根目录运行以下命令，可离线核对索引、全部 PDF 文件与校验清单中的大小和 SHA-256。

```bash
python3 scripts/audit-catalog-pdfs.py
```

Java 构建从 `data/SurveyLibrary/` 打包整库索引和主题树。后端启动时在一个事务内将它们同步到 MySQL 的 `catalog_*` 表，每条题录的 PDF 相对路径保存在 `catalog_paper.pdf`，已收集的出版与来源信息通过论文 ID 存入 `catalog_paper_evidence`。下架条目的馆藏行、来源信息、分类关联、标签和推荐一并清理。个人工作台、上传附件、阅读历史、笔记和对话按账号管理。MySQL 使用 Compose 命名卷 `mysql-data`。备份用户精读数据时，应同时备份该卷和 `data/kesearch/` 中的上传原件与解析结果。

## 测试

```bash
./scripts/test.sh
```

脚本重新构建完整服务栈，运行 MySQL 集成测试、Python 离线测试、健康检查及 Playwright 浏览器测试。在新安装的 Linux 环境中，如果 Chromium 缺少系统库，可在 `frontend` 中运行 `npx playwright install --with-deps --only-shell chromium`。需要指定真实读本的浏览器用例会按本机数据选择执行。

在已安装 Chat2Flow Python 服务依赖的环境中，可运行 `python scripts/verify-survey-map.py` 对本机指定的真实论文复验。脚本检查原文关系、证据位置与文献归属，并在去除全部图表后重新生成示例导图。用 `python scripts/verify-survey-map.py --published --paper 2502.11221` 可直接核对已发布的 PlanGenLLMs 导图与原文 Figure 1。缺少样本时会列出需要先解析的馆藏论文。[导图验收脚本](./scripts/verify-survey-map.py)
