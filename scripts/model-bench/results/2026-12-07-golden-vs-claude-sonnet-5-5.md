# Model benchmark: golden vs claude-sonnet-5-5

2026-12-07 · 3 run(s) · tasks: tips · 30 calls

**Baseline:** golden — `claude-sonnet-5-5` recorded 2026-11-10 at `e02e9283`, 3 run(s).

**Prompts since the golden:** tips: prompt changed for 10 of 10 cases.

## Not in golden

These cases are in the case set but not in the golden, so they have no baseline and were not run: re-record to include them (`pnpm ai-eval --record`).

- `tips/et-notes-method-two-trays` — re-record to include it

## Regressions

None.

## Other changes outside noise

The gap between the means is larger than both models’ run-to-run ranges, but crosses no regression threshold: the metric has none, the change is smaller than its threshold, or it goes the better way. These moved for real, so read each change for the worse — a lower rate, or more out-of-pool meal IDs — as a possible regression.

None.

## Within noise

The gap between the means is no larger than the wider of the two models’ run-to-run ranges, so these differences are not evidence either way.

None.

## Judge

Counts are for claude-sonnet-5-5. claude-code/opus compared the two models' output for each case and run without knowing which wrote which, once in each order. A **win** or **loss** needs both orders to agree; a disagreement, or a `tie` from either, is a **tie**. Win rate is wins ÷ (wins + losses): ties are left out and shown beside it. A win rate under 40% over at least 5 decided pairs is a regression. A pair is skipped when either model's call errored.

| Task | Wins | Ties | Losses | Skipped | Judge errors | Win rate                     |
| ---- | ---- | ---- | ------ | ------- | ------------ | ---------------------------- |
| tips | 10   | 11   | 9      | 0       | 0            | 52.6% (10 won of 19 decided) |

## tips

| Metric                                        | golden | claude-sonnet-5-5 | Delta   | Noise |
| --------------------------------------------- | ------ | ----------------- | ------- | ----- |
| Completed (no error, not cut off)             | 100.0% | 100.0%            | ±0.0 pp | noise |
| Answered without error                        | 100.0% | 100.0%            | ±0.0 pp | noise |
| Item counts in range                          | 100.0% | 100.0%            | ±0.0 pp | noise |
| Follows the adjustment instruction            | 100.0% | 100.0%            | ±0.0 pp | noise |
| Leaves out what the changed list doesn't have | 100.0% | 100.0%            | ±0.0 pp | noise |
| Keeps the notes' times and temperatures       | 100.0% | 100.0%            | ±0.0 pp | noise |
| No step made from a note that is not a method | 100.0% | 100.0%            | ±0.0 pp | noise |

| Operational                                                           | golden                   | claude-sonnet-5-5          |
| --------------------------------------------------------------------- | ------------------------ | -------------------------- |
| Calls                                                                 | 30                       | 30                         |
| Latency p50                                                           | 6.4s                     | 5.7s                       |
| Latency max (budget 45.0s, `STEPS_AI_BUDGET_MS`)                      | 10.7s                    | 17.0s                      |
| Calls over budget                                                     | 0                        | 0                          |
| Calls retried (latency includes retries)                              | 0                        | 0                          |
| Errors                                                                | none                     | none                       |
| Truncated (`finishReason: length`)                                    | 0                        | 0                          |
| Tokens / call (input · output · reasoning · cache read · cache write) | 4 · 715 · 226 · 2491 · 0 | 4 · 751 · 264 · 2352 · 264 |
| Cost / call                                                           | $0.0077                  | $0.0086                    |

**Total cost:** $0.26 (claude-sonnet-5-5 $0.26 over 30 calls, judge claude-code/opus $0.0000 over 60 calls). The golden's $0.23 was spent when it was recorded.
