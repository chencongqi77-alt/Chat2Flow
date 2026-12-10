# Chat2Flow · 综述工作台与知识地图

Chat2Flow 用于浏览大语言模型综述、阅读原始 PDF，并把章节、引文、研究演进和私人笔记关联到原文页码。新部署自带完整公共题录、引用榜单和三篇可精读的演示论文。

## 快速开始

先按下文“只下载三篇演示原件”检出源码。已有对应版本生产镜像时，也可以直接使用轻量部署包。公网 IP、HTTPS 反向代理、旧卷迁移和镜像部署命令见运维手册。[部署与恢复](docs/deployment.md)

在 Linux 或 WSL2 中使用 Bash、Git、Python 3、util-linux（flock）、Docker Engine 与 Docker Compose 2.24.4 或以上版本，开启 BuildKit。业务源码随当前提交检出。首次构建需联网获取基础镜像和 Maven、npm、PyPI 依赖。正式栈在容器中编译 Java 与前端。

```bash
# 已按下文轻量检出 Chat2Flow 后，在仓库根目录执行
export COMPOSE_PROFILES=pageindex,monitoring
./scripts/prod.sh init
./scripts/prod.sh doctor
./scripts/prod.sh build
./scripts/prod.sh up
./scripts/prod.sh status
```

打开首页，注册自己的账号。在右上角「综述记录」选择 `2604.15951v2.pdf`，可查看第 2 页原图、综述导图和研究演进。三个演示读本均附带已生成的公开解读，直接阅读无需模型密钥。[打开 Chat2Flow](http://127.0.0.1:32000/) · [监控面板](http://127.0.0.1:3000/) · [演示读本与原文来源](data/SurveyLibrary/demo-readings/README.md)

### 复现的数据

| 内容 | 空环境第一次启动时的来源 |
|---|---|
| MySQL 表、索引和初始状态 | Spring 启动时由 Flyway 依次执行版本迁移，随后导入公共数据。[数据库资源](backend/src/main/resources) |
| 1,194 条公开题录，12 个一级主题、81 个二级主题 | 从同一提交的索引和主题树同步到 MySQL。[馆藏与校验清单](data/SurveyLibrary/README.md) |
| 1,192 份 PDF，约 3.49 GB | 完整克隆包含原件和 SHA-256 清单。另有 2 条题录仅提供来源页。[PDF 清单](data/SurveyLibrary/manifest.tsv) |
| 全馆及各主题的高频引用 | Java 将随仓库发布的公开快照导入 MySQL，首页可查看前 20 项及引用它们的综述。[引用快照](backend/src/main/resources/bibliography/public-citations.jsonl.gz) |
| 三篇演示论文的章节、引文、图表、导图、演进和解读 | 启动脚本核对 Git 中的 PDF 和同版本读本包，并安装到本机工作区。[读本安装脚本](scripts/install-demo-readings.py) |
| 账号、上传、历史、笔记和对话 | 从空状态开始，写入该部署的 MySQL 卷与工作区。迁移已有用户数据需单独冷备份和恢复。[备份步骤](docs/deployment.md#备份升级和回退) |

以下两项检查分别核对 Git 中所有 PDF，以及登录用户在正式栈里实际读到的馆藏和演示原件。第二条会在目标实例注册一个验收账号。

```bash
python3 scripts/audit-catalog-pdfs.py
python3 scripts/test-production.py --base http://127.0.0.1:32000
```

`./scripts/prod.sh down` 停止本项目的容器并保留数据卷。再次执行同一条 `up` 命令即可继续使用。

### 只下载三篇演示原件

带宽有限时，可用以下命令代替完整克隆，再执行上面的初始化、构建和启动命令。这种检出包含全部题录、引用快照和三篇演示原件。精读其他论文时需要联网获取原文，或先用 `git sparse-checkout disable` 补齐所有原件。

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

## 本地开发与测试

KESearch 从 `services/kesearch/Deal_survey/` 安装解析包，SPA 的阅读器样式在 `frontend/src/reading/reader-base.css`。可选 PageIndex 服务从 `vendor/pageindex/` 安装离线 Flash 索引包。[源码范围、固定提交与许可](docs/upstream.md)

开发栈使用宿主 JDK 21、Node.js 24 LTS（至少 24.22.1）、npm 和 curl，MySQL 与 Python 服务在 Compose 中运行。开发默认使用 5173、`.env.dev` 和 `data/runtime/dev`。生产默认使用 32000、`.env` 和 `data/runtime/prod`。[部署与运行模式](docs/deployment.md)

```bash
./scripts/dev.sh up --pageindex
./scripts/test.sh
```

首次在 Linux 运行浏览器测试，如果缺少系统库，在 `frontend` 目录执行 `npx playwright install --with-deps --only-shell chromium`。默认轻量检出可以运行三篇演示读本的端到端测试。历史 93 条全量结果还使用 RAG 综述的 34 节 MinerU 读本、基础模型综述和指定 DOI 的 Crossref 书目。仅有原始 PDF 时，离线解析的 RAG 目录与这份测试样本不同。附加样本准备条件见报告。[工程化整改与本轮验收](docs/refactoring-report.md)

## 配置模型与 PDF 解析

需要更改端口或配置在线服务时，编辑当前模式的 `init` 命令创建的私有配置文件（权限为 `0600`）。它沿用本机已生成的 MySQL 密码。编辑后重新运行启动命令，已有的 `.env` 会优先使用。阿里云和 MinerU 独立配置，密钥由 Chat2Flow 的 Python 服务读取。[配置模板](./.env.example)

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

## PDF 阅读与双链笔记

在「原文阅读」中选中文字或框选区域，可将摘录写入私人笔记，并从笔记跳回同一版 PDF 的原页。个人中心支持笔记导入、Markdown 和 Obsidian 导出。创建个人工作台可使用公开清单或本地附件。上传新的文字型 PDF 可离线解析，新增生成式解读和 AI 对话依赖配置的模型。[阅读与笔记手册](docs/pdf-reader.md)

## 技术文档

[本轮整改、实测与剩余限制](docs/refactoring-report.md)

[架构与模块边界](docs/architecture.md) · [部署、监控与冷恢复](docs/deployment.md) · [任务协议](docs/task-protocol.md) · [依赖版本及数据来源](docs/upstream.md) · [最终验收与课程第六章](docs/report-evidence.md)
