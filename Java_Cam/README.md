# JAVA_Cam · 综述阅读与知识地图

JAVA_Cam 是一个在本机运行的论文阅读工作台。你可以从大语言模型研究领域的知识地图进入专题，按年份选择综述，也可以上传自己的 PDF。阅读器将论文中的分类、代表文献和证据页组织在同一张可交互的导图中。

## 快速开始

在 Linux 或 WSL 的 Bash 中准备 JDK 21、Node.js 24 LTS（24.22.1 或更高的 24.x 版本）、npm、Python 3、Git、curl 和 util-linux。Docker Engine 需已运行，Docker Compose 需支持 BuildKit 的 `additional_contexts` 和 `up --wait`。Java 使用仓库中的 Maven Wrapper，两个 Python 服务通过 Docker 构建。

首次检出可使用 Git 的部分克隆，只取应用源码。已有仓库副本时，进入其中的 `Java_Cam/` 即可。

```bash
git clone --depth=1 --filter=blob:none --sparse https://github.com/chencongqi77-alt/KESearch.git
cd KESearch
git sparse-checkout set Java_Cam
cd Java_Cam
```

在 `Java_Cam/` 中执行以下命令。首次拉取依赖和镜像需要联网。

```bash
./scripts/fetch-python-refs.sh
./scripts/dev.sh init
./scripts/dev.sh up --pageindex
```

启动后打开[知识地图](http://127.0.0.1:5173/)或[论文上传与阅读入口](http://127.0.0.1:5173/reader.html)。首次打开一篇馆藏论文时会下载原件。默认配置从 PDF 文本层和书签恢复章节，可用上传的文字型 PDF 开始阅读。需要模型生成的综述导图时，按下节配置阿里云。只运行馆藏、阅读器和导图可使用 `./scripts/dev.sh up`，附加的 `--pageindex` 启用按页问答。

```bash
./scripts/dev.sh status
./scripts/dev.sh down
```

`status` 显示实际服务状态。`down` 停止本项目的进程和容器，已解析的论文及数据库在下次启动时可继续使用。

## 配置模型与 PDF 解析

`init` 为本机创建权限为 `0600` 的 `.env`，并为 MySQL 生成密码。编辑该文件后重新运行启动命令。阿里云和 MinerU 独立配置，密钥由 KESearch 服务读取。[配置模板](./.env.example)

| 配置项 | 用途 |
| --- | --- |
| `ALIYUN_API_KEY` | 用于综述导图的模型精读、摘要、翻译和图表解读。 |
| `ALIYUN_BASE_URL` | 填入与密钥对应的百炼兼容地址，通常以 `/compatible-mode/v1` 结尾。留空使用阿里云北京公共端点。 |
| `ALIYUN_MODEL` | 主模型 ID，模板预设 `qwen3.6-plus`。可改为自己工作空间中可调用、支持结构化输出的模型。 |
| `ALIYUN_TRANSLATION_MODEL`、`ALIYUN_FIGURE_MODEL` | 可分别选择翻译模型和支持图像输入的模型，留空时使用主模型。 |
| `JAVACAM_ONLINE_PROCESSING`、`KET_MINERU_API_TOKEN` | 默认值 `0` 使用本地 PDF 文本层。处理扫描件或提取版面图表时，设为 `1` 并填写自己的 MinerU Token。 |
| `MYSQL_PORT`、`KESEARCH_PORT`、`PAGEINDEX_PORT`、`BACKEND_PORT`、`FRONTEND_PORT` | 默认本机端口依次为 3307、8101、8102、8080 和 5173。 |

选择模型端点时按阿里云工作空间、地域及密钥类型核对地址。开启 MinerU 会将所选 PDF 提交给解析服务，启用模型精读会向阿里云发送相应的原文片段或图像。[百炼接入地址](https://help.aliyun.com/zh/model-studio/base-url) · [MinerU 接口文档](https://mineru.net/doc/docs/)

## 使用导图

打开一篇已解析的论文，进入「综述导图」。导图会先显示有物理页码和原文依据的内容。配置模型后，工作器会精读正文、组织概念、核对引文归属，并为可取得来源的代表文献补充研究细节。可恢复的作者总分类图提供分类和排列顺序。缺少总图时，工作器会利用章节结构和正文里的分类陈述建立分支。

原文阅读左侧的目录按章节编号和标题格式识别章节，过滤出版信息和通讯作者脚注。配置阿里云后，目录中难以判定的候选标题会连同页码和后续正文交给模型复核。

导图右上角标明当前显示的是原图预览、正文预览，还是 Agent 已核对的节点数量。英文分类标题统一使用标题式大小写，保留 ChatGPT、LLM 等专名的拼写。点击节点可在阅读辅助栏查看完整标题和分类依据。

点击分类可展开下一级概念或关联文献，再点同一节点即可收起。作者在原图中标注了方法名时，文献卡片优先显示该方法名。点击卡片可在侧栏查看完整书目题名、引句、出处及物理页码，点击页码返回 PDF。画布支持拖动、缩放和重置。「研究演进」从同一篇综述的书目出发，按研究方向和发表年份展示论文。

## 项目结构

| 目录 | 内容 |
| --- | --- |
| [frontend](./frontend) | React、Vite、知识地图和 PDF 阅读器。 |
| [backend](./backend) | Spring Boot、MyBatis、馆藏、上传任务、访问控制和同源 API。 |
| [services/kesearch](./services/kesearch) | 论文解析、正文证据、阿里云模型调用与综述导图生成。 |
| [services/pageindex](./services/pageindex) | 按需建立本地物理页索引，供阅读器检索问答。 |
| [reference](./reference/README.md) | 上游依赖、锁定版本与数据来源。 |
| [scripts](./scripts) | 依赖获取、启动停止和验收工具。 |

馆藏元数据来自固定版本的 KESearch SurveyLibrary。MySQL 使用 Compose 命名卷。论文原件、解析结果、模型生成缓存、运行日志均位于本机 `data/`。Git 忽略这些运行文件及本机环境配置。

## 测试

```bash
./scripts/test.sh
```

脚本重新构建完整服务栈，运行 MySQL 集成测试、Python 离线测试、健康检查及 Playwright 浏览器测试。在新安装的 Linux 环境中，如果 Chromium 缺少系统库，可在 `frontend` 中运行 `npx playwright install --with-deps --only-shell chromium`。需要指定真实读本的浏览器用例会按本机数据选择执行。

在已安装 KESearch Python 依赖的环境中，可运行 `python scripts/verify-survey-map.py` 对本机指定的真实论文复验。脚本检查原文关系、证据位置与文献归属，并在去除全部图表后重新生成示例导图。缺少样本时会列出需要先解析的馆藏论文。[导图验收脚本](./scripts/verify-survey-map.py)
