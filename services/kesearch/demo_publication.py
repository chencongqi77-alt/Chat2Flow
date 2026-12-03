"""Read the published views installed alongside the three bundled catalogue PDFs."""
from functools import lru_cache
import json


@lru_cache(maxsize=12)
def _read(path, size, mtime_ns):
    return json.loads(path.read_text(encoding="utf-8"))


def published_view(folder, name):
    path = folder / "demo" / name
    try:
        stat = path.stat()
    except FileNotFoundError:
        return None
    return _read(path, stat.st_size, stat.st_mtime_ns)
