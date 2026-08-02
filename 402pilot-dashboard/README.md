# 402Pilot Experiment Replay Dashboard

A zero-build static website that replays the 402Pilot buyer-side decision process from the frozen experiment logs.

## What is shown

- A complete 10,000-purchase PA-DCT trace for seed 00, including real chosen arms, task buckets, quality, failures, charges, wallet use, and payment-aware reward.
- Buyer-to-provider purchase paths whose density and width follow the observed allocation.
- Three synchronized regimes: S1 stationary, S2 P-mid outage (rounds 3,000–5,500), and S3 P-premium promotion (round 1,000).
- A trailing-200 provider-allocation curve averaged over all 30 paired seeds.
- Q and realized-cost posteriors reconstructed from chosen-only feedback with the locked experiment settings.
- The full endpoint comparison across evaluated policies, using the 30-seed aggregate artifact.

## Data provenance

- Individual transaction replay: `results/.../padct/seed_00.jsonl`
- Allocation curve: 30 PA-DCT seed logs per scenario
- Endpoint metrics: `results/main_table/agg.json` (with the compact artifact used as a fallback)

Run `python3 generate_data.py` from this directory whenever those source artifacts change. It rebuilds the checked-in `data.js`, so the dashboard remains self-contained and does not need access to the multi-gigabyte `results/` tree at runtime.

## Local preview

From this directory, run `python3 -m http.server 8000`, then open `http://localhost:8000`.

## GitHub Pages

The repository workflow publishes this folder to
<https://mccodeai.github.io/402Pilot/> whenever Dashboard files change on
`main`.

No build tools, packages, backend, or API keys are required.
