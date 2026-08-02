#!/usr/bin/env python3
"""Build the self-contained dashboard dataset from frozen replay logs.

The live market replays one complete, real PA-DCT trace (seed 00). The
allocation chart is a trailing-200 share averaged over all 30 paired seeds,
and endpoint metrics come from the benchmark's aggregated main-table artifact.
"""

from __future__ import annotations

import json
import math
from collections import Counter
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
OUT = Path(__file__).with_name("data.js")
ARMS = ["P-cheap", "P-mid", "P-premium", "P-adv", "P-flaky"]
ARM_INDEX = {arm: i for i, arm in enumerate(ARMS)}
BUCKETS = ["T1", "T2", "T3a", "T3b"]
BUCKET_INDEX = {bucket: i for i, bucket in enumerate(BUCKETS)}
SPEC_COSTS = [0.0005, 0.002, 0.01, 0.002, 0.002]
SCENARIO_DIRS = {
    "S1": ROOT / "results/scenario_sweep/S1/padct",
    "S2": ROOT / "results/scenario_sweep/S2/padct",
    "S3": ROOT / "results/scenario_sweep_s3promo/padct",
}


def read_rows(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line]


def rounded(value: float, digits: int = 5) -> float:
    return round(float(value), digits)


def posterior(mean0: float, prior_var: float, noise_var: float, n: float, total: float) -> tuple[float, float]:
    precision = 1.0 / prior_var + n / noise_var
    variance = 1.0 / precision
    mean = variance * (mean0 / prior_var + total / noise_var)
    return mean, math.sqrt(variance)


def build_trace_and_posteriors(rows: list[dict], scenario: str) -> tuple[dict, list[dict]]:
    arms: list[str] = []
    tasks: list[str] = []
    qualities: list[int] = []
    failures: list[str] = []
    snapshots: list[dict] = []

    # Four task buckets x five providers. Counts are shared by Q and C.
    n = [[0.0] * 5 for _ in range(4)]
    utility_sum = [[0.0] * 5 for _ in range(4)]
    cost_sum = [[0.0] * 5 for _ in range(4)]
    gamma = 0.999

    for row in rows:
        round_idx = int(row["round"])
        arm_idx = ARM_INDEX[row["chosen_arm"]]
        bucket_idx = BUCKET_INDEX[row["task_type"]]

        arms.append(str(arm_idx))
        tasks.append(str(bucket_idx))
        qualities.append(round(float(row["quality"]) * 1000))
        failures.append("1" if row["failure_flag"] else "0")

        for b in range(4):
            for a in range(5):
                n[b][a] *= gamma
                utility_sum[b][a] *= gamma
                cost_sum[b][a] *= gamma

        # Preserve every early belief transition so the deliberately slow
        # opening can show chosen-only learning purchase by purchase. Later
        # rounds are compacted because playback and posterior motion accelerate.
        if round_idx <= 50 or (round_idx <= 200 and round_idx % 10 == 0) or round_idx % 50 == 0:
            q_mean: list[list[float]] = []
            q_sd: list[list[float]] = []
            c_mean: list[list[float]] = []
            c_sd: list[list[float]] = []
            for b in range(4):
                q_mean_row: list[float] = []
                q_sd_row: list[float] = []
                c_mean_row: list[float] = []
                c_sd_row: list[float] = []
                for a in range(5):
                    qm, qs = posterior(0.5, 1.0, 0.09, n[b][a], utility_sum[b][a])
                    cm, cs = posterior(SPEC_COSTS[a], 1e-4, 1e-6, n[b][a], cost_sum[b][a])
                    q_mean_row.append(rounded(qm))
                    q_sd_row.append(rounded(qs))
                    c_mean_row.append(rounded(cm, 7))
                    c_sd_row.append(rounded(cs, 7))
                q_mean.append(q_mean_row)
                q_sd.append(q_sd_row)
                c_mean.append(c_mean_row)
                c_sd.append(c_sd_row)
            snapshots.append({"r": round_idx, "qm": q_mean, "qs": q_sd, "cm": c_mean, "cs": c_sd})

        n[bucket_idx][arm_idx] += 1.0
        utility_sum[bucket_idx][arm_idx] += float(row["utility"])
        cost_sum[bucket_idx][arm_idx] += float(row["charged_cost_usdc"])

    trace = {
        "arms": "".join(arms),
        "tasks": "".join(tasks),
        "qualityMilli": qualities,
        "failures": "".join(failures),
    }
    return trace, snapshots


def build_allocation(log_dir: Path) -> list[dict]:
    seed_arms: list[str] = []
    for path in sorted(log_dir.glob("seed_*.jsonl")):
        rows = read_rows(path)
        seed_arms.append("".join(str(ARM_INDEX[row["chosen_arm"]]) for row in rows))
    if len(seed_arms) != 30:
        raise RuntimeError(f"expected 30 seeds in {log_dir}, found {len(seed_arms)}")

    points: list[dict] = []
    for end in range(0, 10001, 50):
        if end == 0:
            shares = [0.2] * 5
        else:
            start = max(0, end - 200)
            per_seed: list[list[float]] = []
            for actions in seed_arms:
                window = actions[start:end]
                counts = Counter(window)
                denom = max(1, len(window))
                per_seed.append([counts[str(i)] / denom for i in range(5)])
            shares = [sum(seed[i] for seed in per_seed) / len(per_seed) for i in range(5)]
        points.append({"r": end, "s": [rounded(value, 4) for value in shares]})
    return points


def main() -> None:
    # The local experiment rollup contains the main-table extensions
    # (PM-Greedy, LinCBwK-Adapt, and SW-TS) in addition to the compact
    # reference artifact. Prefer it so the dashboard can show every policy.
    aggregate_path = ROOT / "results/main_table/agg.json"
    if not aggregate_path.exists():
        aggregate_path = ROOT / "artifacts/results/main_table/agg.json"
    aggregate = json.loads(aggregate_path.read_text(encoding="utf-8"))
    scenario_meta = {
        "S1": {
            "name": "Stationary",
            "short": "Stable market",
            "description": "No announced change. PA-DCT pays an exploration cost, then remains mid-dominated.",
            "adaptT": None,
        },
        "S2": {
            "name": "Mid outage",
            "short": "30% billed failures",
            "description": "P-mid is forced to fail on 30% of rounds from 3,000–5,500, then recovers.",
            "adaptT": 1467,
        },
        "S3": {
            "name": "Premium promotion",
            "short": "$0.010 → $0.002",
            "description": "P-premium drops to the mid-tier price at round 1,000 without an announcement.",
            "adaptT": 200,
        },
    }

    scenarios: dict[str, dict] = {}
    for scenario, log_dir in SCENARIO_DIRS.items():
        rows = read_rows(log_dir / "seed_00.jsonl")
        if len(rows) != 10_000:
            raise RuntimeError(f"expected 10,000 rounds for {scenario}/seed_00")
        trace, posterior = build_trace_and_posteriors(rows, scenario)
        scenarios[scenario] = {
            **scenario_meta[scenario],
            "trace": trace,
            "posterior": posterior,
            "allocation": build_allocation(log_dir),
            "metrics": aggregate[scenario],
        }

    payload = {
        "meta": {
            "rounds": 10_000,
            "budget": 50,
            "seeds": 30,
            "tasks": 823,
            "responses": 20_575,
            "versions": 5,
            "buckets": BUCKETS,
            "traceSeed": 0,
            "allocationWindow": 200,
            "gamma": 0.999,
            "nu": 0.5,
            "alpha": 2.0,
            "cMax": 0.01,
        },
        "providers": [
            {"id": "P-cheap", "price": 0.0005, "model": "qwen3.5-flash", "role": "weakest cheap tier"},
            {"id": "P-mid", "price": 0.002, "model": "GPT-5.4-mini", "role": "reliable mid tier"},
            {"id": "P-premium", "price": 0.01, "model": "GPT-5.4", "role": "strongest premium tier"},
            {"id": "P-adv", "price": 0.002, "model": "GPT-5.4-mini", "role": "60% fluent wrong answers"},
            {"id": "P-flaky", "price": 0.002, "model": "GPT-5.4-mini", "role": "40% billed timeouts"},
        ],
        "scenarios": scenarios,
    }
    serialized = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    OUT.write_text(
        "/* Generated from frozen replay logs by generate_data.py. */\n"
        f"window.EXPERIMENT_DATA={serialized};\n",
        encoding="utf-8",
    )
    print(f"wrote {OUT} ({OUT.stat().st_size / 1024:.1f} KiB)")


if __name__ == "__main__":
    main()
