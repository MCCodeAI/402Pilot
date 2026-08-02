# 402Pilot

An AI agent with a crypto wallet can pay for a web service per call — that is
what x402-style payment protocols make possible. 402Pilot answers the question
that comes next: **which service should the agent buy?**

Picture five providers that can all do your task. One is cheap and weak, one is
expensive and strong, one quietly returns bad answers, one times out but bills
you anyway. The wallet holds 50 USDC, every payment is final, and the only way
to learn how good a provider is, is to pay it. The market also moves: a provider
can break, or cut its price, halfway through the run.

402Pilot is the decision layer that makes that call round after round and keeps
learning from what it paid for. It sits above payment execution and does not
depend on any particular payment protocol.

## Live Dashboard

Explore the full 10,000-round buyer replay, provider allocation, Bandit beliefs,
wallet pressure, and market adaptation in the interactive
[402Pilot Dashboard](https://mccodeai.github.io/402Pilot/).

The dashboard uses frozen run data and deploys directly from
`402pilot-dashboard/` through GitHub Pages.

## How It Works

The policy is **PA-DCT** — Payment-Aware Discounted Contextual Thompson
Sampling. For every provider it keeps two running beliefs:

* how good its answers are, tracked separately per task type
* how much it actually charges

Both beliefs fade old evidence over time. That is the "discounted" part, and it
is why a provider that breaks or drops its price gets noticed instead of being
judged forever on its history.

Each round the policy drops the providers it cannot afford, draws one random
sample from each remaining provider's two beliefs, and takes the best score:

```text
score = (1 - lambda) * sampled_quality  -  lambda * sampled_cost
```

`lambda` is wallet pressure, squashed into [0, 1). Burn the wallet faster than
the budget allows and it rises, so the policy leans cheap; spend slowly and it
falls, so the policy can afford quality. A billed timeout counts against quality
as well as cost. Only the provider that was actually paid reports back — every
other provider that round stays unknown.

## The Benchmark

Comparing policies against live LLM APIs is noisy and expensive: prices drift,
models change, and every rerun costs money again. So the responses were
generated once and are replayed: 823 tasks (coding, multi-hop QA, closed-form
web QA, open-ended QA) x 5 providers x 5 response versions = 20,575 recorded
answers, already scored. Every policy sees the same answers under the same
seeds, so any difference between policies is the policy's own doing.

The five providers:

| Provider | Price | What it is |
| --- | ---: | --- |
| P-cheap | 0.0005 USDC | cheap and weak |
| P-mid | 0.002 USDC | solid middle option |
| P-premium | 0.01 USDC | best answers, 5x the mid price |
| P-adv | 0.002 USDC | mid price, but adversarially prompted to answer badly |
| P-flaky | 0.002 USDC | mid price, but times out about 40% of the time and bills anyway |

The three markets:

| Scenario | What happens |
| --- | --- |
| S1 Stationary | nothing changes |
| S2 Mid outage | P-mid starts failing 30% of the time between rounds 3,000 and 5,500 |
| S3 Premium promo | P-premium cuts its price from 0.01 to 0.002 USDC at round 1,000 |

Each cell is 30 seeds x 10,000 rounds on a 50 USDC wallet. The reported numbers
are mean answer quality, how much of the wallet was spent, ROI (quality per
dollar), and the gap to a replay oracle that always picks the best affordable
provider.

## What We Found

No policy wins everything, and PA-DCT is not built to. In a market that never
changes, always buying the mid-tier provider is hard to beat, and PA-DCT pays a
small exploration cost to come second. The interesting part is what happens when
the market moves:

* **S2** — P-mid starts failing, and PA-DCT shifts away from it, holding 0.761
  mean quality on 43% of the wallet.
* **S3** — P-premium goes on sale, and PA-DCT picks that up through its cost
  belief: premium usage climbs from about 4% to about 60%, giving the smallest
  gap to the oracle among non-oracle policies (0.121).

Across all three markets PA-DCT is the only non-oracle policy without a clear
failure mode on quality, ROI, and oracle gap together: mean rank 2.89 of 8, and
never worse than 4 of 8. Fixed policies win their own scenario and lose badly
elsewhere, and one learning comparator (SW-TS) has no budget pressure at all and
exhausts the wallet under every seed in S1 and S2.

## Repository Layout

```text
402Pilot/
├── artifacts/results/       # aggregated reference values for verification
├── 402pilot-dashboard/      # interactive GitHub Pages experiment replay
├── data/tasks/              # committed benchmark task subsets
├── data/pregen/             # frozen provider responses and scores
├── experiments/             # locked experiment configuration
├── infrastructure/x402/     # local x402 quote-pay-receipt witness
├── pilot402/                # core Python package
├── scripts/                 # experiment, metric, and witness entry points
└── tests/                   # unit and integration tests
```

Local working materials, logs, visualization drafts, and bulk `results/`
outputs are intentionally ignored by Git. The frozen replay records under
`data/pregen/` and the aggregated reference values under `artifacts/results/`
are committed as reproducibility artifacts.

## Installation

```bash
python -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
```

The core package requires Python 3.11 or newer.

## Running Tests

```bash
pytest
```

The x402 integration test is skipped by default because it requires the local
Docker witness stack. See [infrastructure/x402/README.md](infrastructure/x402/README.md)
for that setup.

## Running Experiments

All benchmark results come from replaying the committed frozen records in
`data/pregen/`. Reproduction needs no API keys, no network access, and no
Docker.

Reproduce the main results table:

```bash
mkdir -p logs results
python -m scripts.run_scenario_sweep     # S1 and S2
python -m scripts.run_s3_promo           # S3
python -m scripts.compute_main_table     # prints the table
```

The locked configuration is [experiments/main.yaml](experiments/main.yaml): 30
seeds, 10,000 rounds, 50 USDC wallet. Runners load it by default, accept
`--num-seeds` and `--num-rounds` for a quick smoke run, and are resumable —
rerunning the same command skips cells that already completed.

The remaining analyses read the same logs:

| Entry point | Produces |
| --- | --- |
| `scripts.compute_significance` | paired-seed significance table |
| `scripts.run_ablation_matrix`, `scripts.run_s3_promo_ablation`, `scripts.compute_ablation_metrics` | component ablations |
| `scripts.run_hyperparam_sensitivity`, `scripts.compute_hyperparam_sensitivity` | hyperparameter sensitivity |
| `scripts.compute_sweep_summaries` | comparator sensitivity sweeps |
| `scripts.compute_baseline_diagnostics` | per-policy allocation traces |

Each script's module docstring documents its arguments and output paths.
Aggregated reference values are committed under `artifacts/results/` for
checking a rerun against the published benchmark snapshot. Replay is
deterministic: the same code, data, and seeds produce byte-identical logs on any
machine.

## x402 Integration Witness

Optional, and separate from the benchmark. The witness demonstrates that the
`PaymentExecutor` interface in `pilot402/core/interfaces.py` is satisfiable
against a live HTTP 402 quote-pay-receipt round-trip. No reported number
depends on it, and the benchmark loop never constructs the x402 executor.

`infrastructure/x402/docker-compose.yml` brings up a local Anvil fork, an x402
facilitator, and a FastAPI provider stand-in, all bound to localhost. Setup
needs Docker and a mainnet RPC URL for the fork:

```bash
cp infrastructure/x402/.env.example infrastructure/x402/.env   # set MAINNET_FORK_RPC_URL
./scripts/x402_witness.sh --rounds 3
```

See [infrastructure/x402/README.md](infrastructure/x402/README.md) for the
stack description and the gated integration test.

## Regenerating the Frozen Replay

Not needed for reproduction — the records are committed under `data/pregen/`.
Regenerating them requires LLM API keys in `.env` and issues 20,575 live
provider calls plus judge calls:

```bash
python -m scripts.run_pregen experiments/main.yaml --dry-run   # print the call plan
bash scripts/run_full.sh                                       # resumable
python -m scripts.calibration_report                           # per-provider check
```

## Data Availability

The task subsets in `data/tasks/` and the frozen replay records in
`data/pregen/` are committed: 823 effective tasks, five response versions per
task-provider pair for 20,575 provider-response records, plus the judge cache
used for open-ended QA scoring. This lets readers rerun policy sweeps without
making fresh LLM calls.

The benchmark subset combines material from HumanEval, HotpotQA, TriviaQA, and
OpenAssistant OASST1. Source links, licenses, and redistribution notes are
listed in [data/ATTRIBUTION.md](data/ATTRIBUTION.md).

Aggregated reference values are committed under `artifacts/results/`. The full
local `results/` tree is not, because it is several gigabytes of per-round logs
that the scripts regenerate.

## License

Research and educational use is permitted. For commercial licensing or written
authorization, please contact the author at <yligt@connect.hkust-gz.edu.cn>.
See [LICENSE](LICENSE).
