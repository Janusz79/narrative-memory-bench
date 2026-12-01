# Real embeddings for the benchmark, with voyage-4-nano running locally on
# CPU. Called by embeddings.mjs:
#
#   .venv/bin/python embed.py <input.json> <output.json>
#
# Input: {"dim": 512, "documents": [...], "queries": [...]}.
# Output: the vectors and the timings (model load, documents, one query at a
# time). With "binary": true the vectors go into two float32 files next to
# the output (.documents.f32 and .queries.f32): hundreds of thousands of
# vectors in JSON would be unreadable.

import json
import os
import sys
import time

import numpy
import psutil
import torch

from sentence_transformers import SentenceTransformer

input_file, output_file = sys.argv[1], sys.argv[2]
with open(input_file, encoding="utf-8") as f:
    data = json.load(f)
dim = data["dim"]

t0 = time.perf_counter()
# Voyage's official model; its custom code only adds bidirectional attention
# on top of Qwen3. The model ships in bfloat16; on a CPU without bfloat16
# instructions float32 is about four times faster, but uses twice the RAM
# (BENCH_VOYAGE_DTYPE).
dtype = os.environ.get("BENCH_VOYAGE_DTYPE", "float32")
model = SentenceTransformer("voyageai/voyage-4-nano", trust_remote_code=True, truncate_dim=dim, device="cpu",
                            model_kwargs={"dtype": getattr(torch, dtype)})
load_time = time.perf_counter() - t0

t0 = time.perf_counter()
documents = model.encode_document(data["documents"], batch_size=32, normalize_embeddings=True,
                                  show_progress_bar=len(data["documents"]) > 10000)
documents_time = time.perf_counter() - t0

# One query at a time, as when a new testimony is born at the table.
queries, query_times = [], []
for text in data["queries"]:
    model.encode_query([text], normalize_embeddings=True)
    t0 = time.perf_counter()
    v = model.encode_query([text], normalize_embeddings=True)[0]
    query_times.append(time.perf_counter() - t0)
    queries.append(v)

binary = data.get("binary", False)
if binary:
    documents.astype("float32").tofile(output_file + ".documents.f32")
    numpy.array(queries, dtype="float32").tofile(output_file + ".queries.f32")

with open(output_file, "w", encoding="utf-8") as f:
    json.dump({
        "documents": [] if binary else [[round(float(x), 6) for x in v] for v in documents],
        "queries": [] if binary else [[round(float(x), 6) for x in v] for v in queries],
        "timings": {
            "dtype": dtype,
            "load_s": round(load_time, 2),
            "documents_s": round(documents_time, 2),
            "per_document_ms": round(1000 * documents_time / max(1, len(data["documents"])), 2),
            "per_query_ms": [round(1000 * t, 1) for t in query_times],
            # Peak memory of the process: how much RAM the machine needs.
            "peak_memory_mb": round(psutil.Process().memory_info().peak_wset / 1e6) if sys.platform == "win32"
            else round(psutil.Process().memory_info().rss / 1e6),
        },
    }, f)
