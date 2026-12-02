# SurveyLibrary 大模型综述库

SurveyLibrary 为研究者提供可按主题查找的大语言模型综述。每条题录都包含馆藏 ID 与公开来源链接。完整检出后，可离线阅读库内的 PDF。

## 收录规模

下表统计整库索引、主题树和 PDF。年份按题录记录，涵盖预印本的公开年份或正式出版年份。

| 项目 | 数量或年份 |
| --- | ---: |
| 题录 | 1,194 |
| 基础馆藏 | 961 |
| 2026 年两批补录 | 233 |
| 本地 PDF | 1,192 |
| 仅提供来源页 | 2 |
| 最早收录年份 | 2022 |
| 最近收录年份 | 2026 |
| 一级主题 | 12 |
| 二级主题 | 81 |

## 来源与使用

一期采用 KalyanKS-NLP、AiHubCN 和 NiuTrans 的综述清单，二期采用 Max Hort、Fernando Vallecillos-Ruiz 和 Leon Moonen 整理的 DataSED 书目。各链接指向本库采用的固定提交。[KalyanKS-NLP](https://github.com/KalyanKS-NLP/LLM-Survey-Papers-Collection/tree/ac2a7fe847c199afcf4382b143e87e9f0b32812c) · [AiHubCN](https://github.com/AiHubCN/Awesome-LLM-Survey/tree/4ef976f8d1a8e67a3080b51348eb7133d17b35e6) · [NiuTrans](https://github.com/NiuTrans/ABigSurveyOfLLMs/tree/2c4092a2959cc1d35b3885b07ca5e9f32ac20412) · [DataSED](https://github.com/dataSED-condenSE/LLM-Survey-Survey/tree/7df227c67db78b653ac0de472232e6ebb45725c9)

DataSED 清单采用 CC BY 4.0，本库对其条目进行了筛选、去重和分类。单篇 PDF 的使用与转交条件以原文的许可为准。[DataSED 许可](https://github.com/dataSED-condenSE/LLM-Survey-Survey/blob/7df227c67db78b653ac0de472232e6ebb45725c9/LICENSE)

| 文件 | 用法 |
| --- | --- |
| [index.json](index.json) | 整库题录。`url` 指向公开记录，`pdf` 指向相对于本目录的原件或为空字符串，`topics` 和 `labels` 保存直接分类和标签。补录的 `pdfUrl` 保存公开 PDF 来源，可用时还保留标识、授权与其他来源证据。 |
| [taxonomy.json](taxonomy.json) | 整库主题树。`children` 列出子主题，`recommended` 保存精选题录 ID 和顺序，`aliases` 保留历史主题 ID。 |
| [papers/](papers/) | 整库 PDF 原件。按索引中给出的路径打开，arXiv 文件名可能带版本后缀。 |
| [manifest.tsv](manifest.tsv) | 每份原件的论文 ID、相对路径、字节大小、SHA-256 与页数，以及已记录的下载来源、实际获取地址、版本和对应论文的核验结果。 |

复制或交付时保持上述相对位置。arXiv 论文的馆藏 ID 使用不含版本后缀的公开编号，其他论文使用带来源前缀的标识，例如 `doi:` 或 `openreview:`。两条只提供来源页的题录标有 `access: source_only`，可从 `url` 打开来源页。

## 主题与精选

一级主题按目录顺序为综合综述、基础与架构、数据、训练与适应、提示与上下文、大模型推理、知识与检索增强、大模型智能体、评测与基准、模型理解与可信性、推理执行、效率与系统、多模态与多语言、大模型应用。每篇论文可以关联多个主题。浏览一级主题时，合并该节点及其子节点的论文并按 ID 去重。精选引用该主题或其子主题内的题录。 [主题目录](taxonomy.json)

## 质量控制

按公开标识、题名、作者和版本线索合并重复论文，核对 arXiv 或 Crossref 的题名与年份，并比对交付版本的实际封面。对带有出版商扉页的 PDF，同时核对正文首页。早期馆藏的验收还包括逐页解析、渲染与异常页复查。当前整库的文件大小、页数、来源和 SHA-256 记录在同一份校验清单中。

完整检出原件后，可从本目录运行下列命令离线核对。脚本检查重复 ID、缺失或孤立 PDF、文件头尾，以及校验清单中的路径、大小和 SHA-256。仅提供来源页的题录单独列出。

```bash
python3 ../../scripts/audit-catalog-pdfs.py
```

后端启动时根据索引和主题树同步 MySQL 的馆藏表，主题关联与精选均以这两份文件为准。历史采集记录可在上游固定版本中查阅。 [上游依赖与数据来源](../../docs/upstream.md) · [轻量检出](../../README.md#快速开始)
