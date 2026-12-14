#!/usr/bin/env python3
"""Send an H100 host's GPU metrics and running jobs to the scheduler."""

import argparse
import csv
from datetime import datetime, timezone
import json
import subprocess
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.request import build_opener

from gpu_http import RefuseRedirect, configured_connection, post_json
from gpu_processes import ProgressReceiver, process_sample, utc_iso

INTERVAL = 5
GPU_INDICES = set(range(8))
QUERY = (
    "index,uuid,utilization.gpu,memory.used,memory.total,temperature.gpu"
)


def metric(value):
    value = value.strip()
    if value.strip("[]").casefold() in {"n/a", "not supported", "-", ""}:
        return None
    return int(value)


def collect(progress=None):
    output = subprocess.run(
        ["nvidia-smi", "--query-gpu=" + QUERY, "--format=csv,noheader,nounits"],
        capture_output=True,
        text=True,
        check=True,
        timeout=4,
    )
    gpus = []
    indices = {}
    for index, uuid, utilization, used, total, temperature in csv.reader(output.stdout.splitlines()):
        indices[uuid.strip()] = int(index)
        gpus.append(
            {
                "index": int(index),
                "utilizationPct": metric(utilization),
                "memoryUsedMiB": metric(used),
                "memoryTotalMiB": metric(total),
                "temperatureC": metric(temperature),
            }
        )
    if len(gpus) != len(GPU_INDICES) or {gpu["index"] for gpu in gpus} != GPU_INDICES:
        raise ValueError("expected GPU indices 0 to 7")
    try:
        processes = process_sample(indices, progress)
    except (OSError, subprocess.SubprocessError, ValueError):
        processes = None
    return {
        "sampledAt": utc_iso(datetime.now(timezone.utc)),
        "gpus": sorted(gpus, key=lambda gpu: gpu["index"]),
        "processes": processes,
    }


def send(opener, url, headers, sample):
    payload = post_json(opener, url, headers, sample, timeout=7, response_limit=4096)
    if payload.get("ok") is not True:
        raise ValueError("the scheduler did not acknowledge this sample")
    return payload.get("stored") is True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--sample", action="store_true", help="print a local sample without uploading")
    mode.add_argument("--once", action="store_true", help="send one sample and exit")
    args = parser.parse_args()

    if args.sample:
        try:
            print(json.dumps(collect(), indent=2))
        except (OSError, subprocess.SubprocessError, ValueError) as error:
            print(f"GPU sampling failed: {type(error).__name__}", file=sys.stderr)
            return 1
        return 0

    try:
        origin, headers = configured_connection("GPU_TELEMETRY_INGEST_KEY", "X-GPU-Telemetry-Key")
    except ValueError as error:
        print(f"Collector configuration: {error}", file=sys.stderr)
        return 2
    opener = build_opener(RefuseRedirect())
    url = origin + "/api/telemetry"
    progress = None
    if not args.once:
        try:
            progress = ProgressReceiver()
        except (AttributeError, OSError) as error:
            print(f"GPU progress reporting unavailable: {type(error).__name__}", file=sys.stderr, flush=True)
    backoff = INTERVAL
    while True:
        started = time.monotonic()
        try:
            stored = send(opener, url, headers, collect(progress))
        except HTTPError as error:
            print(f"GPU report rejected with HTTP {error.code}", file=sys.stderr, flush=True)
        except (OSError, URLError, subprocess.SubprocessError, ValueError) as error:
            print(f"GPU report failed: {type(error).__name__}", file=sys.stderr, flush=True)
        else:
            if args.once:
                print("Sample uploaded." if stored else "Scheduler already has a newer sample.")
                return 0
            backoff = INTERVAL
            time.sleep(max(0, INTERVAL - (time.monotonic() - started)))
            continue

        if args.once:
            return 1
        time.sleep(backoff)
        backoff = min(backoff * 2, 30)


if __name__ == "__main__":
    raise SystemExit(main())
