# 上游依赖与数据来源

两个 Python 包从本仓库的本地构建上下文安装。开发与生产使用同一份源码。下面的提交标识用于核查来源和审查升级。

| 依赖 | 仓库内范围与用途 | 固定来源 |
| --- | --- | --- |
| Deal_survey 0.1.0 | 业务包、命令入口、阅读器 Web 资源与单元测试。KESearch 调用其 PDF 和 MinerU 解析、章节与引文处理。独立阅读器保留原样式，Chat2Flow 前端维护迁入的 CSS。[本地源码](../services/kesearch/Deal_survey) | Chat2Flow（原 KESearch）`87fe6e5646bf29fa301292d56972a667773ad41a` 的 `Deal_survey/`。[固定提交](https://github.com/chencongqi77-alt/Chat2Flow/tree/87fe6e5646bf29fa301292d56972a667773ad41a/Deal_survey) |
| PageIndex 0.2.10 | Flash 离线索引及解析所需的词表和字符映射。包内说明记录了上游文件和裁剪范围。[内置源码](../vendor/pageindex) · [MIT License](../vendor/pageindex/LICENSE) | VectifyAI/PageIndex `d6b4a0a3344f1d4e525ee19f8ce9608a8626beae`。[固定提交](https://github.com/VectifyAI/PageIndex/tree/d6b4a0a3344f1d4e525ee19f8ce9608a8626beae) |

前端通过 npm 安装 React Flow、D3 和 EmbedPDF，版本记录在锁文件中。React Flow 和 D3 提供交互地图。EmbedPDF 的浏览器组件负责 PDF 阅读与跳页。 [npm 锁文件](../frontend/package-lock.json) · [React Flow](https://github.com/xyflow/xyflow) · [D3](https://github.com/d3/d3) · [EmbedPDF 许可与第三方声明](https://github.com/embedpdf/embed-pdf-viewer/blob/9af4d9ee755d6e5c20a8055654e895a81b95fb83/LICENSING.md)

Chat2Flow 的基础馆藏来自原 KESearch 固定提交 `87fe6e5646bf29fa301292d56972a667773ad41a`，原目录的 Git 树 ID 为 `eb24d7e36701c6d0dc7a04fdfc8ba17d4cf773a0`。基础馆藏及历次补录统一收录在本仓库的 `data/SurveyLibrary/`。Java 后端用整库索引与主题树同步 MySQL，阅读服务按同一份索引访问 `papers/` 下的原件。PDF 的校验与来源信息汇总在 `manifest.tsv`。 [Chat2Flow 馆藏说明](../data/SurveyLibrary/README.md) · [历史馆藏说明](https://github.com/chencongqi77-alt/Chat2Flow/blob/87fe6e5646bf29fa301292d56972a667773ad41a/SurveyLibrary/README.md)

SurveyLibrary 对 DataSED 的条目做了筛选、去重和分类。DataSED 清单采用 CC BY 4.0。单篇论文的使用条件见对应原文。 [DataSED 许可](https://github.com/dataSED-condenSE/LLM-Survey-Survey/blob/7df227c67db78b653ac0de472232e6ebb45725c9/LICENSE)

综述导图的文献分类、证据核对与修订流程参考了 IterSurvey、PaperQA 和 OpenScholar。 [IterSurvey](https://github.com/HancCui/IterSurvey_Autosurveyv2) · [PaperQA](https://github.com/whitead/paper-qa) · [OpenScholar](https://github.com/AkariAsai/OpenScholar)

运行时按当前发布的 `manifest.tsv` 核对原件 SHA-256。管理员可用 `CATALOG_PDF_BASE_URL` 指向 HTTPS 数据镜像，镜像根目录直接存放清单中的 PDF 文件名。默认分发地址固定在 Chat2Flow 数据提交 `095e45c998ad60a7b8f2e5a106678a18f397dd6e`。历史 URL 仍参与生成既有读本 ID。[馆藏读取实现](../services/kesearch/catalog_jobs.py)

源码审查还保留了两处有明确用途的历史标识。可选的 scripts/benchmark-build.py 用本机已有 Git 对象重建历史性能基线，完整历史仅用于该维护实验。catalog_jobs.py 中的旧 KESearch URL 是稳定 UUID 的输入。正常构建、安装演示读本及启动均从当前检出或发布包读取业务源码。用户主动导入的 GitHub 清单、论文 PDF 和远端 AI 调用分别属于业务数据或模型服务。
