# 上游依赖与数据来源

从仓库根目录运行 `./scripts/fetch-python-refs.sh`，将锁定的 Deal_survey 和 PageIndex 提交准备到本地 `reference/`。Deal_survey 来自曾命名为 KESearch 的 Chat2Flow 仓库，脚本继续使用 `reference/KESearch/` 作为本地路径。该依赖使用部分克隆和稀疏检出，只取构建所需的源文件和前端资源。Git 忽略本地 `reference/` 目录。 [依赖获取脚本](../scripts/fetch-python-refs.sh)

| 依赖 | 项目中的用途 | 锁定来源 |
| --- | --- | --- |
| Deal_survey | 解析 PDF 和 MinerU 结果，生成带章节、书目、引文位置的读本，提供阅读器资源。 | [锁定的 Deal_survey 源码](https://github.com/chencongqi77-alt/Chat2Flow/tree/87fe6e5646bf29fa301292d56972a667773ad41a/Deal_survey) |
| PageIndex | 通过 Flash 索引读取 PDF 目录、页面文字和物理页码，供本地问答检索。 | [PageIndex 源码](https://github.com/VectifyAI/PageIndex/tree/d6b4a0a3344f1d4e525ee19f8ce9608a8626beae) · [MIT 许可](https://github.com/VectifyAI/PageIndex/blob/d6b4a0a3344f1d4e525ee19f8ce9608a8626beae/LICENSE) |

前端通过 npm 安装 React Flow、D3 和 EmbedPDF，版本记录在锁文件中。React Flow 和 D3 提供交互地图。EmbedPDF 的浏览器组件负责 PDF 阅读与跳页。 [npm 锁文件](../frontend/package-lock.json) · [React Flow](https://github.com/xyflow/xyflow) · [D3](https://github.com/d3/d3) · [EmbedPDF 许可与第三方声明](https://github.com/embedpdf/embed-pdf-viewer/blob/9af4d9ee755d6e5c20a8055654e895a81b95fb83/LICENSING.md)

Chat2Flow 的基础馆藏来自原 KESearch 固定提交 `87fe6e5646bf29fa301292d56972a667773ad41a`，原目录的 Git 树 ID 为 `eb24d7e36701c6d0dc7a04fdfc8ba17d4cf773a0`。基础馆藏及历次补录统一收录在本仓库的 `data/SurveyLibrary/`。Java 后端用整库索引与主题树同步 MySQL，阅读服务按同一份索引访问 `papers/` 下的原件。PDF 的校验与来源信息汇总在 `manifest.tsv`。 [Chat2Flow 馆藏说明](../data/SurveyLibrary/README.md) · [历史馆藏说明](https://github.com/chencongqi77-alt/Chat2Flow/blob/87fe6e5646bf29fa301292d56972a667773ad41a/SurveyLibrary/README.md)

SurveyLibrary 对 DataSED 的条目做了筛选、去重和分类。DataSED 清单采用 CC BY 4.0。单篇论文的使用条件见对应原文。 [DataSED 许可](https://github.com/dataSED-condenSE/LLM-Survey-Survey/blob/7df227c67db78b653ac0de472232e6ebb45725c9/LICENSE)

综述导图的文献分类、证据核对与修订流程参考了 IterSurvey、PaperQA 和 OpenScholar。 [IterSurvey](https://github.com/HancCui/IterSurvey_Autosurveyv2) · [PaperQA](https://github.com/whitead/paper-qa) · [OpenScholar](https://github.com/AkariAsai/OpenScholar)
