# 上游依赖与数据来源

从项目根目录运行 `./scripts/fetch-python-refs.sh`，取得 KESearch 和 PageIndex 的锁定提交。KESearch 使用稀疏检出，只下载构建所需的 Python 读本源码、前端资源及馆藏元数据。单篇论文在用户选择阅读时下载。上游工作树由 Git 忽略。[依赖获取脚本](../scripts/fetch-python-refs.sh)

| 依赖 | 项目中的用途 | 锁定来源 |
| --- | --- | --- |
| KESearch / Deal_survey | 解析 PDF 与 MinerU 结果，生成带章节、书目、引文位置的读本，提供阅读器资源。 | [KESearch 源码](https://github.com/chencongqi77-alt/KESearch/tree/87fe6e5646bf29fa301292d56972a667773ad41a/Deal_survey) |
| KESearch / SurveyLibrary | 提供论文 ID、题名、年份、下载位置及主题分类供 Java 导入。 | [馆藏来源与数据说明](https://github.com/chencongqi77-alt/KESearch/tree/87fe6e5646bf29fa301292d56972a667773ad41a/SurveyLibrary) |
| PageIndex | 通过 Flash 索引读取 PDF 目录、页面文字和物理页码，供本地问答检索。 | [PageIndex 源码](https://github.com/VectifyAI/PageIndex/tree/d6b4a0a3344f1d4e525ee19f8ce9608a8626beae) · [上游 MIT 许可](https://github.com/VectifyAI/PageIndex/blob/d6b4a0a3344f1d4e525ee19f8ce9608a8626beae/LICENSE) |

前端通过 npm 获取 React Flow、D3 和 EmbedPDF，准确版本记录在锁文件中。React Flow 和 D3 提供交互地图，EmbedPDF 的浏览器组件负责 PDF 阅读与跳页。[npm 锁文件](../frontend/package-lock.json) · [React Flow](https://github.com/xyflow/xyflow) · [D3](https://github.com/d3/d3) · [EmbedPDF 许可与第三方声明](https://github.com/embedpdf/embed-pdf-viewer/blob/9af4d9ee755d6e5c20a8055654e895a81b95fb83/LICENSING.md)

SurveyLibrary 对 DataSED 的条目做了筛选、去重和分类，DataSED 清单采用 CC BY 4.0。单篇论文的使用条件见对应原文。[SurveyLibrary 数据说明](https://github.com/chencongqi77-alt/KESearch/blob/87fe6e5646bf29fa301292d56972a667773ad41a/SurveyLibrary/README.md) · [DataSED 许可](https://github.com/dataSED-condenSE/LLM-Survey-Survey/blob/7df227c67db78b653ac0de472232e6ebb45725c9/LICENSE)

综述导图的文献分类、证据核对与修订流程参考了 IterSurvey、PaperQA 和 OpenScholar。[IterSurvey](https://github.com/HancCui/IterSurvey_Autosurveyv2) · [PaperQA](https://github.com/Future-House/paper-qa) · [OpenScholar](https://github.com/AkariAsai/OpenScholar)
