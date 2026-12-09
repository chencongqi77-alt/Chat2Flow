"""FastAPI routes for the pinned reader's job and artifact protocol."""
from pathlib import Path
from urllib.parse import quote
from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, JSONResponse
from deal_survey.server import ASSET, IMAGE_TYPES, RequestError


def resource_routes(require_access):
    api = APIRouter()
    headers = {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer"}

    @api.get("/api/jobs")
    def list_jobs(request: Request):
        require_access(request)
        return JSONResponse({"jobs": request.app.state.store.list()}, headers=headers)

    @api.post("/api/jobs/{job_id}/retry", status_code=202)
    @api.post("/api/jobs/{job_id}/recheck-links", status_code=202)
    def action(job_id: str, request: Request):
        require_access(request)
        store = request.app.state.store
        job = store.get(job_id)
        if request.url.path.endswith("/retry"):
            if store.broker:
                if job["has_reader"]:
                    raise RequestError(409, "请等待当前任务完成。")
            else:
                job = store.retry(job_id)
        else:
            job = store.recheck_links(job_id)
        return JSONResponse(job, status_code=202, headers=headers)

    @api.get("/api/jobs/{job_id}/{resource}")
    @api.get("/api/jobs/{job_id}/assets/{name}")
    def artifact(job_id: str, request: Request):
        require_access(request)
        name = request.path_params.get("name")
        resource = request.path_params.get("resource")
        store = request.app.state.store
        job = store.get(job_id)
        folder = store.root / job_id
        disposition = "inline"
        filename = None
        if name:
            match = ASSET.fullmatch(name)
            if not match:
                raise RequestError(404, "未找到该文件")
            path, mime = folder / "assets" / name, IMAGE_TYPES[match[1]]
        elif resource == "reader":
            if not job["has_reader"]:
                raise RequestError(409, "阅读内容尚未生成")
            path, mime = folder / "reader.json", "application/json"
        elif resource == "pdf":
            path, mime, filename = folder / "source.pdf", "application/pdf", job["filename"]
        elif resource == "markdown":
            path, mime = folder / "cloud/full.md", "text/markdown"
            filename, disposition = Path(job["filename"]).stem + ".md", "attachment"
        elif resource in {"retry", "recheck-links"}:
            raise RequestError(405, "请使用 POST 提交任务")
        else:
            raise RequestError(404, "未找到该入口")
        if folder.is_symlink() or path.parent.is_symlink() or path.is_symlink() or not path.is_file():
            raise RequestError(404, "未找到该文件")
        if name:
            with path.open("rb") as stream:
                head = stream.read(12)
            signatures = {"png": head.startswith(b"\x89PNG\r\n\x1a\n"), "jpg": head.startswith(b"\xff\xd8\xff"),
                          "gif": head.startswith((b"GIF87a", b"GIF89a")),
                          "webp": head.startswith(b"RIFF") and head[8:12] == b"WEBP"}
            if not signatures[match[1]]:
                raise RequestError(404, "未找到可展示的原图")
        resp_headers = dict(headers)
        if filename:
            resp_headers["Content-Disposition"] = disposition + "; filename*=UTF-8''" + quote(filename, safe="")
        return FileResponse(path, media_type=mime, headers=resp_headers)

    return api
