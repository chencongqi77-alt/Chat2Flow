# Chat2Flow · 综述工作台与知识地图

Chat2Flow 是一个在本机运行的论文阅读工作台。你可以从大语言模型知识地图浏览馆藏综述，在个人中心用自己的清单创建工作台，也可以上传 PDF 精读单篇综述。阅读器将论文中的分类、代表文献和证据页组织在同一张可交互的导图中。

## 快速开始

在 Linux 或 WSL 的 Bash 中准备 JDK 21、Node.js 24 LTS（24.22.1 或更高的 24.x 版本）、npm、Python 3、Git、curl 和 util-linux。Docker Engine 需已运行，Docker Compose 需支持 BuildKit 的 `additional_contexts` 和 `up --wait`。Java 使用仓库中的 Maven Wrapper，两个 Python 服务通过 Docker 构建。

Chat2Flow 源码位于本仓库根目录。完整克隆包含 961 份基础馆藏 PDF 和 231 份补录 PDF。也可以使用下面的命令轻量检出源码、题录和校验清单。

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
/data/public-survey-pdfs/manifest.tsv
EOF
git checkout main
```

首次启动时，从仓库根目录拉取上游依赖并创建本地配置。下载依赖和镜像需要联网。

```bash
./scripts/fetch-python-refs.sh
./scripts/dev.sh init
./scripts/dev.sh up --pageindex
```

启动后可打开 [Chat2Flow 知识地图](http://127.0.0.1:5173/)、[个人中心](http://127.0.0.1:5173/?account=1)或[论文上传与阅读入口](http://127.0.0.1:5173/reader.html)。轻量检出时，进入馆藏精读会按需获取 PDF。默认配置从 PDF 文本层和书签恢复章节，可用上传的文字型 PDF 开始阅读。使用模型生成工作台目录或综述导图时，按下节配置阿里云。`./scripts/dev.sh up` 启动基础服务，附加的 `--pageindex` 启用按页问答。

```bash
./scripts/dev.sh status
./scripts/dev.sh down
```

`status` 显示 Chat2Flow 服务状态。`down` 停止进程和容器，已解析的论文及数据库在下次启动时可继续使用。

轻量检出后，运行 `git sparse-checkout disable` 即可从 GitHub 补齐全部 1,192 份馆藏原件。

## 配置模型与 PDF 解析

`init` 为本机创建权限为 `0600` 的 `.env`，并为 MySQL 生成密码。编辑该文件后重新运行启动命令。阿里云和 MinerU 独立配置，密钥由 Chat2Flow 的 Python 服务读取。[配置模板](./.env.example)

| 配置项 | 用途 |
| --- | --- |
| `ALIYUN_API_KEY` | 用于个人工作台语义目录、综述对话、专题报告、综述导图的模型精读、摘要、翻译和图表解读。 |
| `ALIYUN_BASE_URL` | 填入与密钥对应的百炼兼容地址，通常以 `/compatible-mode/v1` 结尾。留空使用阿里云北京公共端点。 |
| `ALIYUN_MODEL` | 主模型 ID，模板预设 `qwen3.5-flash`。可改为自己工作空间中可调用、支持结构化输出的模型。 |
| `ALIYUN_TRANSLATION_MODEL`、`ALIYUN_FIGURE_MODEL` | 模板分别使用 `qwen-flash` 翻译、`qwen3.5-flash` 读图。显式留空时使用主模型。 |
| `ALIYUN_REPORT_MODEL` | 专题报告使用的模型。留空时使用主模型。 |
| `JAVACAM_ONLINE_PROCESSING`、`KET_MINERU_API_TOKEN` | 默认值 `0` 使用本地 PDF 文本层。处理扫描件或提取版面图表时，设为 `1` 并填写自己的 MinerU Token。 |
| `MYSQL_PORT`、`KESEARCH_PORT`、`PAGEINDEX_PORT`、`BACKEND_PORT`、`FRONTEND_PORT` | 默认本机端口依次为 3307、8101、8102、8080 和 5173。 |

选择模型端点时按阿里云工作空间、地域及密钥类型核对地址。开启 MinerU 会将所选 PDF 提交给解析服务，启用模型精读会向阿里云发送相应的原文片段或图像。[百炼接入地址](https://help.aliyun.com/zh/model-studio/base-url) · [MinerU 接口文档](https://mineru.net/doc/docs/)

## 创建个人工作台

在个人中心选择「创建我的工作台」，填写名称、简介或整理要求，再提交公开 GitHub 清单或本地附件。导入综述条目后，Chat2Flow 会生成候选目录。选定一个方案后，系统按所选目录生成气泡图、主题树和导读。可用公开的计算机视觉综述清单体验这一流程。[CV-Surveys 清单](https://github.com/52CV/CV-Surveys)

工作台资源保存在当前账号下。点击文献节点可在侧栏查看题名、摘要及来源。希望阅读 PDF 原文时，可在个人中心的「精读综述」中上传文件。

## 使用导图

PDF 解析完成后，工作器会在后台生成综述导图。打开「综述导图」时，处理中会显示进度状态，完成后显示导图。配置模型后，工作器会精读正文、组织概念、核对引文归属，并为可取得来源的代表文献补充研究细节。可恢复的作者总分类图提供分类和排列顺序。缺少总图时，工作器会利用章节结构和正文里的分类陈述建立分支。

由正文生成的导图先核对论文归属，再整理层级。只有一个子标题时会合并这一层，末级主题至少有一篇能定位到原文的论文。同级最多展示八个主题，超过时优先保留覆盖不同研究的分支。有明确上级的其余论文可直接在上级展开。完整章节仍可从左侧文章目录阅读。

原文阅读左侧的目录按章节编号和标题格式识别章节，过滤出版信息和通讯作者脚注。配置阿里云后，目录中难以判定的候选标题会连同页码和后续正文交给模型复核。

导图默认显示综述主题和一级分支。英文分类标题统一使用标题式大小写，保留 ChatGPT、LLM 等专名的拼写。点击节点可在阅读辅助栏查看完整标题和分类依据。

点击分类可展开下一级概念或关联文献，再点同一节点即可收起。作者在原图中标注了方法名时，文献卡片优先显示该方法名。点击卡片可在侧栏查看完整书目题名、引句、出处及物理页码，点击页码返回 PDF。画布支持拖动、缩放和重置。「研究演进」从同一篇综述的书目出发，按研究方向和发表年份展示论文。

## 在阅读器中对话

首次进入 Chat2Flow 时先登录或注册。直接打开论文书签也会先显示登录页，登录成功后继续打开该篇综述。在阅读器右侧「AI 对话」可新建对话或打开历史会话继续追问。聊天记录和图片按账号和综述保存。回复的数字引用可展开原文，点击页码即可定位到 PDF。

在输入框键入 `@` 搜索章节，或用加号选择「引用章节」。输入框底部的图片图标用于添加截图，也可以直接粘贴图片。每条消息支持引用最多四个章节、添加最多两张 2 MiB 以内的 PNG 或 JPEG 图片。

## 生成专题报告

在阅读器右侧「AI 对话」的加号菜单中选择「生成报告」，填写技术主题和可选的研究意图。生成期间可以继续阅读，完成后可在「历史报告」打开正文或下载 `.md`。报告保存在当前账号与综述下。

点击段落、比较表或流程图旁的证据编号即可展开出处，并返回原 PDF 的物理页。报告引用的论文来自当前综述的书目。某项结论如果需要独立实验或阅读原始论文才能确定，会在报告中列为待研究的问题。

`POST /api/jobs/{jobId}/reports` 提交异步任务。`GET /api/jobs/{jobId}/reports/{reportId}` 返回状态，完成后包含报告正文和 `report.markdown`。`services/kesearch/report_evidence.py` 按研究问题从导图、研究时间轴、定位信息和全文收集证据卡，`services/kesearch/chat2survey.py` 用这些卡片构建提纲、分节写作、审查和局部修订。提纲和分节修订参考了 [SurveyX](https://github.com/IAAR-Shanghai/SurveyX)，结构化证据卡参考了 [IterSurvey](https://github.com/HancCui/IterSurvey_Autosurveyv2)，带反馈的补检与引用核查参考了 [OpenScholar](https://github.com/AkariAsai/OpenScholar)。

## 项目结构

| 目录 | 内容 |
| --- | --- |
| [frontend](./frontend) | React、Vite、知识地图和 PDF 阅读器。 |
| [backend](./backend) | Spring Boot、MyBatis、馆藏、上传任务、访问控制和同源 API。 |
| [services/kesearch](./services/kesearch) | 论文解析、正文证据、阿里云模型调用与综述导图生成。 |
| [services/pageindex](./services/pageindex) | 按需建立本地物理页索引，供阅读器检索问答。 |
| [data/SurveyLibrary](./data/SurveyLibrary) | 基础馆藏的题录、分类和 PDF 原件。 |
| [data/public-survey-pdfs](./data/public-survey-pdfs) | 231 份补录 PDF 的原件、来源、页数和 SHA-256 校验清单。 |
| `reference/` | 本地上游工作树，由依赖脚本创建。 |
| [docs](./docs/upstream.md) | 上游依赖版本、馆藏来源及授权出处。 |
| [scripts](./scripts) | 依赖获取、启动停止和验收工具。 |

### 平台馆藏与账号数据

公共知识地图有 **1,194 条题录**，由 961 篇基础馆藏和 233 篇补录组成。当前本机资源库共有 **1,192 份 PDF**。基础馆藏使用索引中的相对路径，补录的 231 份原件按论文 ID 的 SHA-256 存放在 `data/public-survey-pdfs/`。另有两条题录保留作者或出版方的来源页，分别是社会推理游戏中的大模型社会智能综述、混合推理系统综述。 [基础索引](./data/SurveyLibrary/index.json) · [主题分类](./data/SurveyLibrary/taxonomy.json) · [首批补录](./backend/src/main/resources/catalog/surveys-2026.json) · [第二批补录](./backend/src/main/resources/catalog/surveys-2026-batch2.json)

阅读服务以只读方式挂载两个公共 PDF 目录。首次打开有原件的综述时，服务从本机复制到阅读任务目录后解析。轻量检出缺少本地副本时，服务会尝试题录指定的远端。迁移到另一台机器时，完整克隆即可取得两组原件。运行以下命令可以离线核对文件与正式清单，并复验补录 PDF 的 SHA-256。

```bash
python3 scripts/audit-catalog-pdfs.py --supplement-manifest data/public-survey-pdfs/manifest.tsv
```

MySQL 使用 Compose 命名卷。启动时，后端在一个事务内将正式清单同步到 `catalog_*` 表，下架条目的馆藏行、分类关联、标签和推荐一并清理。个人工作台、上传附件、阅读历史、笔记和对话由各自的账号数据表管理。备份用户精读数据时，应同时备份 MySQL 卷和 `data/kesearch/` 中的上传原件与解析结果。

## 测试

```bash
./scripts/test.sh
```

脚本重新构建完整服务栈，运行 MySQL 集成测试、Python 离线测试、健康检查及 Playwright 浏览器测试。在新安装的 Linux 环境中，如果 Chromium 缺少系统库，可在 `frontend` 中运行 `npx playwright install --with-deps --only-shell chromium`。需要指定真实读本的浏览器用例会按本机数据选择执行。

在已安装 Chat2Flow Python 服务依赖的环境中，可运行 `python scripts/verify-survey-map.py` 对本机指定的真实论文复验。脚本检查原文关系、证据位置与文献归属，并在去除全部图表后重新生成示例导图。用 `python scripts/verify-survey-map.py --published --paper 2502.11221` 可直接核对已发布的 PlanGenLLMs 导图与原文 Figure 1。缺少样本时会列出需要先解析的馆藏论文。[导图验收脚本](./scripts/verify-survey-map.py)


验收专题报告时，先在馆藏中打开并解析 Huang 等人的幻觉综述（arXiv:2311.05232）和 Zhou 等人的 PFM 综述（arXiv:2302.09419）。配置模型后，在 `frontend/` 中运行下列命令。用例实际生成两份报告，核对关键机制的覆盖、原文证据、PDF 页码、材料缺口、Markdown 下载和账号访问权限。报告 JSON 和 Markdown 保存在 Playwright 测试输出目录。

```bash
LIVE_TOPIC_REPORT=1 npm run test:e2e -- topic-report-live.spec.ts
```
