"""Build an offline, page-addressable PageIndex tree when Java requests one PDF."""
import asyncio
from contextlib import closing
from hashlib import sha256
from hmac import compare_digest
from importlib.metadata import version
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from pageindex.flash import page_index_flash
import pypdfium2 as pdfium
from starlette.concurrency import run_in_threadpool

app = FastAPI(title="Chat2Flow PageIndex", docs_url=None, redoc_url=None)
PARSER = f"pageindex-flash-{version('pageindex')}/evidence-v1"
MAX_PDF_BYTES = 200 * 1024 * 1024
MAX_TEXT_CHARS = 2_000_000
# PDFium's native API cannot be used concurrently in one process.
index_slot = asyncio.Lock()


@app.get("/health")
def health() -> dict[str, str]:
    return {
        "status": "up", "service": "pageindex", "version": version("pageindex"),
        "module": page_index_flash.__module__,
    }


def build_index(path: Path, document_version: str) -> dict:
    pages = []
    size = 0
    with pdfium.PdfDocument(path) as document:
        if not 1 <= len(document) <= 200:
            raise ValueError("PageIndex 支持 1–200 页的 PDF。")
        for index in range(len(document)):
            with closing(document[index]) as page, closing(page.get_textpage()) as text_page:
                text = " ".join(text_page.get_text_bounded().replace("\x00", "").split())
            size += len(text)
            if size > MAX_TEXT_CHARS:
                raise ValueError("PDF 文字层超过单篇索引容量。")
            pages.append({"page": index + 1, "text": text})
    if not any(page["text"] for page in pages):
        raise ValueError("原始 PDF 没有可检索的文字层，请使用已有的解析正文或阅读原图。")
    tree = page_index_flash(path, summary=False, optimize=False)
    sections = []

    def visit(nodes):
        for node in nodes:
            start, end = node["start_index"], node["end_index"]
            if 1 <= start <= end <= len(pages) and node.get("title"):
                sections.append({"title": node["title"], "start": start, "end": end})
            visit(node.get("nodes") or [])

    visit(tree.get("structure", []))
    return {"documentVersion": document_version, "parserVersion": PARSER,
            "pages": pages, "sections": sections}


@app.post("/internal/index")
async def index(request: Request):
    token = os.getenv("JAVACAM_WORKER_TOKEN", "")
    if not token or not compare_digest(token.encode(), request.headers.get("x-javacam-worker", "").encode()):
        return JSONResponse({"error": "请通过 Chat2Flow 工作台访问"}, status_code=403)
    digest = request.headers.get("x-document-version", "")
    if not re.fullmatch("[0-9a-f]{64}", digest):
        return JSONResponse({"error": "缺少有效的文档版本"}, status_code=400)
    if request.headers.get("content-type", "").split(";")[0] != "application/pdf":
        return JSONResponse({"error": "索引输入须为 PDF"}, status_code=415)
    with NamedTemporaryFile(suffix=".pdf") as source:
        actual = sha256()
        total = 0
        async for chunk in request.stream():
            total += len(chunk)
            if total > MAX_PDF_BYTES:
                return JSONResponse({"error": "PDF 超过 200 MiB"}, status_code=413)
            actual.update(chunk)
            source.write(chunk)
        if actual.hexdigest() != digest:
            return JSONResponse({"error": "PDF 内容与文档版本不一致"}, status_code=409)
        source.flush()
        try:
            async with index_slot:
                return await run_in_threadpool(build_index, Path(source.name), digest)
        except ValueError as exc:
            return JSONResponse({"error": str(exc)}, status_code=422)
        except (RuntimeError, pdfium.PdfiumError):
            return JSONResponse({"error": "PageIndex 未能读取此 PDF 的结构或文字层"}, status_code=422)
