# Issue 44 benchmark

`issue44-benchmark.mjs` runs the 20 fixed prompts three times against a baseline checkout and an optimized checkout. It records wall time, provider token usage, model loop counts, retrieval calls, answers, and an anonymized review set. The report directory is intentionally under `.personal-agent-data/` because answers may contain private or provider sourced content.

Run from the repository root with a configured Personal Agent `.env`:

```powershell
node --env-file=apps/personal-agent/.env apps/personal-agent/scripts/issue44-benchmark.mjs <baseline-checkout> <optimized-checkout> apps/personal-agent/.personal-agent-data/issue44-benchmark
```

The script resumes `baseline-progress.json` and `optimized-progress.json` when records already exist. A valid comparison needs 60 completed or explicitly timed out records for each phase. Do not rate `blind-review.json` until both phases finish; save ratings separately, then reveal `blind-map.json` to compare groups.

After the runner writes the anonymous review, rate it with `node --env-file=apps/personal-agent/.env apps/personal-agent/scripts/issue44-blind-review.mjs <report-directory>`. This scorer resumes `ratings.json` and does not read the mapping. Generate the quality and performance report only after all 120 ratings exist: `node apps/personal-agent/scripts/issue44-summarize.mjs <report-directory>`.

The measured interval begins immediately before task submission and ends when the task reaches a terminal state. Token totals come from successful model responses observed by a local counting proxy. This is a single-machine, single-model comparison; report the provider, model, date, and any unavailable signals alongside conclusions.
