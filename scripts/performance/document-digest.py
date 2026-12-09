"""Measure cold/warm SHA-256 verification of a fixed-size PDF-like binary."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter_ns
from exploration import file_digest

with TemporaryDirectory() as temp:
    path = Path(temp) / "source.pdf"
    path.write_bytes(b"%PDF-" + b"r" * (8 * 1024**2 - 5))
    samples = []
    for _ in range(101):
        start = perf_counter_ns()
        value = file_digest(path)
        samples.append((perf_counter_ns()-start)/1000)
    print(json.dumps(dict(bytes=path.stat().st_size,sha256=value,cold_us=samples[0],warm_us=samples[1:],
                          warm_p95_us=sorted(samples[1:])[94])))
