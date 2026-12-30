# Issue #44 Personal Agent performance experiment

Run date: 2026-12-30. The experiment used 20 fixed prompts, three repetitions per prompt, the same model and provider configuration, and 60 runs per phase.

These measurements cover the earlier shared-stage reminder implementation. They do not measure the independent per-budget reminder implementation added afterward.

## Results

| Metric | Baseline | Optimized | Change |
| --- | ---: | ---: | ---: |
| Mean response time | 168.1 s | 177.3 s | 5.52% slower |
| Median response time | 169.0 s | 162.1 s | 4.13% faster |
| Total tokens | 3,766,145 | 3,744,383 | -0.58% |
| Agent loops | 985 | 991 | +0.61% |
| Retrieval tool calls | 45 | 52 | +15.56% |
| Ten-minute timeouts | 3 | 3 | 0 |

The mean target (at least 50% faster) failed. The 25 second median target failed. The 10% token ceiling passed. These results do not support accepting the performance requirement.

## Quality and tradeoffs

| Blinded score (1–5) | Baseline | Optimized | Difference |
| --- | ---: | ---: | ---: |
| Correctness | 3.78 | 3.92 | +0.13 |
| Completeness | 4.10 | 4.13 | +0.03 |
| Verifiability | 3.27 | 3.52 | +0.25 |

Scores by task level:

| Level | Baseline correctness / completeness / verifiability | Optimized correctness / completeness / verifiability |
| --- | ---: | ---: |
| L1 | 5.00 / 5.00 / 4.73 | 5.00 / 5.00 / 5.00 |
| L2 | 3.67 / 3.80 / 3.53 | 3.73 / 3.80 / 3.47 |
| L3 | 3.53 / 4.00 / 2.67 | 4.20 / 4.40 / 3.53 |
| L4 | 2.93 / 3.60 / 2.13 | 2.73 / 3.33 / 2.07 |

One model evaluator rated all 120 answers before the group mapping was read. This is a blinded single-rater comparison, not an independent human panel, and it provides no inter-rater agreement estimate. The product exposes no supported measurable confidence signal, so confidence change cannot be quantified.

## Method and limits

Elapsed time was measured from immediately before task submission to the terminal task state. Token counts came from successful provider responses observed by a local counting proxy; provider billed cost was unavailable. Agent loop counts equal successful provider requests. The baseline records are the previously completed matching 20-prompt, three-repetition group; only optimized runs were rerun after changing reminders. Three tasks in each phase reached the ten-minute timeout and remain in the timing distribution. Provider 503 errors were retried until a sample succeeded or timed out.

Raw answers, anonymized IDs, mappings, ratings, and per-run measurements are in the ignored local directory `apps/personal-agent/.personal-agent-data/issue44-benchmark-continuous-reminder/`.
