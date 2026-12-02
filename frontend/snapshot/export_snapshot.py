"""Export the API responses the radar UI requests into static files (read-only, via TestClient).

    python frontend/snapshot/export_snapshot.py <paths.json> <out_dir>
"""
import json
import sys
from pathlib import Path
from urllib.parse import urlencode

from fastapi.testclient import TestClient

from us_macro_monitor.api.app import app

spec = json.loads(Path(sys.argv[1]).read_text())
out = Path(sys.argv[2])
client = TestClient(app)


def bad(c):
    raise ValueError(f"non-finite JSON constant {c}")


for item in spec["data"]:
    r = client.get("/api/v1" + item["path"])
    r.raise_for_status()
    json.loads(r.text, parse_constant=bad)  # refuse NaN/Infinity
    dest = out / item["file"]
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(r.text)
for item in spec["csv"]:
    r = client.get("/api/v1/macro/export.csv?" + urlencode(item["params"]))
    r.raise_for_status()
    dest = out / item["file"]
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(r.text)
print(f"exported {len(spec['data'])} JSON + {len(spec['csv'])} CSV files to {out}")
