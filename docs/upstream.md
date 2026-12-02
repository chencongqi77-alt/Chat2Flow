# 上游依赖与数据来源

从仓库根目录运行 `./scripts/fetch-python-refs.sh`，将 KESearch 和 PageIndex 的锁定提交准备到本地 `reference/`。KESearch 使用部分克隆和稀疏检出，下载构建所需的读本源码与前端资源。Git 忽略本地 `reference/` 目录。 [依赖获取脚本](../scripts/fetch-python-refs.sh)

| 依赖 | 项目中的用途 | 锁定来源 |
| --- | --- | --- |
| KESearch / Deal_survey | 解析 PDF 和 MinerU 结果，生成带章节、书目、引文位置的读本，提供阅读器资源。 | [KESearch 源码](https://github.com/chencongqi77-alt/KESearch/tree/87fe6e5646bf29fa301292d56972a667773ad41a/Deal_survey) |
| KESearch / SurveyLibrary | 提供论文 ID、题名、年份、下载位置及主题分类。 | [馆藏来源与数据说明](https://github.com/chencongqi77-alt/KESearch/tree/87fe6e5646bf29fa301292d56972a667773ad41a/SurveyLibrary) |
| PageIndex | 通过 Flash 索引读取 PDF 目录、页面文字和物理页码，供本地问答检索。 | [PageIndex 源码](https://github.com/VectifyAI/PageIndex/tree/d6b4a0a3344f1d4e525ee19f8ce9608a8626beae) · [MIT 许可](https://github.com/VectifyAI/PageIndex/blob/d6b4a0a3344f1d4e525ee19f8ce9608a8626beae/LICENSE) |

前端通过 npm 安装 React Flow、D3 和 EmbedPDF，版本记录在锁文件中。React Flow 和 D3 提供交互地图。EmbedPDF 的浏览器组件负责 PDF 阅读与跳页。 [npm 锁文件](../frontend/package-lock.json) · [React Flow](https://github.com/xyflow/xyflow) · [D3](https://github.com/d3/d3) · [EmbedPDF 许可与第三方声明](https://github.com/embedpdf/embed-pdf-viewer/blob/9af4d9ee755d6e5c20a8055654e895a81b95fb83/LICENSING.md)

Chat2Flow 的基础馆藏位于 `data/SurveyLibrary/`。其原始快照来自 KESearch 固定提交 `87fe6e5646bf29fa301292d56972a667773ad41a`，原目录的 Git 树 ID 为 `eb24d7e36701c6d0dc7a04fdfc8ba17d4cf773a0`。Chat2Flow 在本仓库维护收录范围及相应的原件，Java 后端和 PDF 工作器都使用本仓库的清单。SurveyLibrary 对 DataSED 的条目做了筛选、去重和分类。DataSED 清单采用 CC BY 4.0。单篇论文的使用条件见对应原文。 [Chat2Flow 馆藏说明](../data/SurveyLibrary/README.md) · [上游馆藏说明](https://github.com/chencongqi77-alt/KESearch/blob/87fe6e5646bf29fa301292d56972a667773ad41a/SurveyLibrary/README.md) · [DataSED 许可](https://github.com/dataSED-condenSE/LLM-Survey-Survey/blob/7df227c67db78b653ac0de472232e6ebb45725c9/LICENSE)

综述导图的文献分类、证据核对与修订流程参考了 IterSurvey、PaperQA 和 OpenScholar。 [IterSurvey](https://github.com/HancCui/IterSurvey_Autosurveyv2) · [PaperQA](https://github.com/whitead/paper-qa) · [OpenScholar](https://github.com/AkariAsai/OpenScholar)
