# AI eval check: production configuration

2026-12-07 · 3 run(s) · tasks: tips · 33 calls

Models: tips `claude-sonnet-5-5`

## Result

**Fail.** 1 of 7 gates failed:

- **tips · Answered without error:** 97.0% (90.9%–100.0%), needs ≥ 100.0%

## Gates

Each gate holds a metric's mean over all runs, with the run-to-run range in brackets, to an absolute threshold, and each task's slowest call to 80% of its route budget. A metric no case in this set measures passes as _not measured_.

| Task | Gate                                          | Observed             | Threshold                             | Result   |
| ---- | --------------------------------------------- | -------------------- | ------------------------------------- | -------- |
| tips | Answered without error                        | 97.0% (90.9%–100.0%) | ≥ 100.0%                              | **fail** |
| tips | Item counts in range                          | 97.0% (90.9%–100.0%) | ≥ 90.0%                               | pass     |
| tips | Follows the adjustment instruction            | 100.0%               | ≥ 80.0%                               | pass     |
| tips | Leaves out what the changed list doesn't have | 100.0%               | ≥ 100.0%                              | pass     |
| tips | Keeps the notes' times and temperatures       | 100.0%               | ≥ 100.0%                              | pass     |
| tips | No step made from a note that is not a method | 100.0%               | ≥ 100.0%                              | pass     |
| tips | Max latency                                   | 22.8s                | ≤ 36.0s (80% of `STEPS_AI_BUDGET_MS`) | pass     |

## tips

| Metric                                        | claude-sonnet-5-5    | Gate     |
| --------------------------------------------- | -------------------- | -------- |
| Answered without error                        | 97.0% (90.9%–100.0%) | ≥ 100.0% |
| Item counts in range                          | 97.0% (90.9%–100.0%) | ≥ 90.0%  |
| Follows the adjustment instruction            | 100.0%               | ≥ 80.0%  |
| Leaves out what the changed list doesn't have | 100.0%               | ≥ 100.0% |
| Keeps the notes' times and temperatures       | 100.0%               | ≥ 100.0% |
| No step made from a note that is not a method | 100.0%               | ≥ 100.0% |

| Operational                                                           | claude-sonnet-5-5             |
| --------------------------------------------------------------------- | ----------------------------- |
| Calls                                                                 | 33                            |
| Latency p50                                                           | 8.4s                          |
| Latency max (budget 45.0s, `STEPS_AI_BUDGET_MS`)                      | 22.8s                         |
| Calls over budget                                                     | 0                             |
| Calls retried (latency includes retries)                              | 0                             |
| Errors                                                                | AI_NoObjectGeneratedError × 1 |
| Truncated (`finishReason: length`)                                    | 1                             |
| Tokens / call (input · output · reasoning · cache read · cache write) | 4 · 868 · 370 · 1782 · 891    |
| Cost / call                                                           | $0.0113                       |

**Total cost:** $0.37 over 33 calls.
