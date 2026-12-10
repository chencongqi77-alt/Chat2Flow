# PageIndex Flash

Chat2Flow 内置 Vectify AI 的 PageIndex 0.2.10，固定提交为 `d6b4a0a3344f1d4e525ee19f8ce9608a8626beae`。本目录随附上游 MIT License。[上游源码](https://github.com/VectifyAI/PageIndex/tree/d6b4a0a3344f1d4e525ee19f8ce9608a8626beae) · [许可证](LICENSE)

服务使用 `pageindex.flash.page_index_flash(pdf, summary=False, optimize=False)` 生成物理页码索引。内置范围包括上游的 Flash 版面与书签解析模块、文件名处理，以及 Flash 加载的五份 JSON 词表和字符映射。词表作为 wheel 的包资源安装。

本地裁剪集中在 `pageindex/__init__.py`、`flash/api.py`、`utils.py`、`tree_optimize.py` 和打包元数据。Flash 入口保留离线分支，共用工具只保留该分支调用的树节点、标题和页码函数。包名、版本和入口模块名沿用上游，以兼容已生成的索引。升级时按服务入口核对导入和包资源，运行 PageIndex 离线测试，并用相同 PDF 比对目录、页码和正文。
