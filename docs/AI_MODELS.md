# AI models

Which Claude model each AI feature runs on, and how the AI eval (`pnpm ai-eval`) checks that a change to a model, a prompt or a budget is better, not only unbroken, before it ships.

Every model ID lives in `src/lib/ai/models.ts`, and every price in `MODEL_PRICES` in `src/lib/ai/pricing.ts`. Each route's AI time budget is in `src/lib/ai/budgets.ts`. The eval lives in `scripts/model-bench/`. Its old script name still works for one release and prints a deprecation line.

## Which run a change needs

The eval has three runs. Each writes a report to `scripts/model-bench/results/`, and the PR that makes the change commits it and cites it in its body. `scripts/pr-review.sh` asks for that report when the diff touches `models.ts`, `budgets.ts`, a request builder the eval imports or text it sends, or a committed case (HON-904).

| The PR changes                                                                                                                                                                                                                                                                         | Run                                                               | Section                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------- |
| A model constant in `src/lib/ai/models.ts`                                                                                                                                                                                                                                             | A comparison, current model as baseline, new as candidate, judged | Compare → Two models            |
| A request builder (`prompts.ts`, `recipe-prompt.ts`, `imagine-request.ts`, `review-request.ts`, `preparation-steps.ts`, `cook-question.ts`, `adjust-recipe.ts` in `src/lib/ai`), or text they send: an output schema (`recipe-schema.ts`, `types.ts`) or `src/lib/vague-quantities.ts` | `--baseline golden`, judged                                       | Compare → A prompt change       |
| A case under `scripts/model-bench/cases/`, or a budget in `budgets.ts`                                                                                                                                                                                                                 | `--check`                                                         | Check the current configuration |

After a model promotion or an accepted prompt change merges, re-record the golden (Record the golden).

**Every run costs real money**, except `--dry-run`, which prints the call count and an estimate. A real run needs `ANTHROPIC_API_KEY` in `.env`. The eval never runs in CI.

### Budget

`--max-usd` caps one run; a monthly budget caps the month (HON-1572). Before a real run, `pnpm ai-eval` sums the `**Total cost:**` line of every report in `scripts/model-bench/results/` whose filename date is in the current month, and adds this run's estimate.

- **The budget** is `AI_EVAL_MONTHLY_USD` in `.env`, default `40`. The owner's API budget of 200 USD a month is shared with the production app.
- **Over the budget,** the run prints the month's spend, this run's estimate and the budget, and exits 1 before any API call.
- **At 75% of the budget,** it prints a warning line and runs.
- **`--allow-over-budget`** runs anyway and prints the same line, so the override shows in the terminal log. An unattended worker never passes it: it files the run as a Todo follow-up instead (`.claude/skills/plan-issue/ai-eval.md` → **Budget gate:**).
- **`--dry-run`** prints the month's spend and the budget beside its estimate.
- A report with no `**Total cost:**` line is skipped with a warning.

Known limit: the gate reads the reports in this working tree. A report in another worktree that has not merged is not counted, so the gate undercounts on a busy day. It still stops a loop of re-runs.

## Check the current configuration

A comparison (below) says which of two models is better. `--check` asks the absolute question: does the configuration we ship pass? It runs one model per task against the same cases and scorers, holds each metric to a fixed gate, and exits 1 when any gate fails.

```bash
pnpm ai-eval --check --dry-run                        # what a bare check calls, and its cost
pnpm ai-eval --check                                  # each task on its constant in models.ts
pnpm ai-eval --check --model claude-sonnet-5-5        # every task on one model
```

Without `--model`, each task runs on its production constant: plan `PLANNING_MODEL`, recipe `RECIPE_MODEL`, imagine `IMAGINE_MODEL`, review `REVIEW_MODEL`, tips `STEPS_MODEL`, cook-question `COOK_QUESTION_MODEL`, adjust `ADJUST_MODEL`. `--task`, `--runs`, `--max-usd` and `--dry-run` work as in a comparison. `--check` cannot be combined with `--baseline`, `--candidate`, `--judge` or `--judge-api`, and `--model` only goes with `--check`. Every model it would call needs a `MODEL_PRICES` entry, as in a comparison. A check costs about half a comparison: one model, one call per case and run.

A gate holds the metric's mean over all runs, with the run-to-run range shown beside it, to a threshold. The metric thresholds were set from the first live run (HON-859), with margin. The latency gate has no margin: it is the same 80% line the comparison uses.

| Task          | Metric                                                                                                     | Gate                        |
| ------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------- |
| plan          | First-try valid, valid after repair, structure valid                                                       | 100%                        |
| plan          | Out-of-pool meal IDs                                                                                       | 0                           |
| recipe        | Ingredient recall, ingredient precision                                                                    | ≥ 95% (measured 98.8–99.4%) |
| recipe        | Quantity + unit exact, confidence tier agrees                                                              | 100%                        |
| imagine       | All checks pass, exactly 3 meals, servings = household size, ≥ 2 ingredients each, no forbidden ingredient | 100%                        |
| review        | Every ID exactly once                                                                                      | 100%                        |
| review        | Seeded errors corrected                                                                                    | ≥ 70% (measured 80%)        |
| review        | Correct quantities kept                                                                                    | ≥ 85% (measured 91.7–93.6%) |
| tips          | Answered without error                                                                                     | 100%                        |
| tips          | Item counts in range                                                                                       | ≥ 90%                       |
| tips          | Follows the adjustment instruction                                                                         | ≥ 80%                       |
| tips          | Leaves out what the changed list doesn't have                                                              | 100%                        |
| cook-question | Answered without error, metric units only, off-topic declined, no forbidden suggestion                     | 100%                        |
| cook-question | ≤ 100 words, ≤ 4 sentences, names the expected answer                                                      | ≥ 90%                       |
| cook-question | Leaves out what the changed list doesn't have                                                              | 100%                        |
| adjust        | Answered without error, originals listed, amounts given, no change when none is needed, no forbidden food  | 100%                        |
| adjust        | Proposes the expected changes                                                                              | ≥ 90%                       |
| adjust        | Flags an instruction only the steps can follow                                                             | ≥ 80%                       |
| every task    | Max latency                                                                                                | ≤ 80% of the route budget   |

The tips count gate is below 100% because the counts ("2-3 pitfalls", "3-5 pieces of equipment") are a prompt instruction that production does not enforce: the tips schema has no length bound, so a fourth pitfall renders as a fourth item. Over the 24 tips calls (8 cases × 3 runs) it allows 2 answers out of range; a 100% gate failed the first record on one (HON-929). An errored call also scores as a miss on it, so tips errors are gated separately, at 100%, by _answered without error_. Open product question: should the schema reject a fourth pitfall (the route's fallback then applies) or show it? If it rejects, the gate goes back to 100%.

The cook-question word ceilings are 100 words for an answer and 50 for a decline, and an answer has at most 4 sentences. The first run (HON-972), under the prompt's "2 to 4 sentences" alone, had English answers at 65 to 141 words, often in 5 or 6 sentences, and a decline that offers help with the step as a second sentence. HON-1003 changed the rule to "2 or 3 short sentences, never more than 4, and under 80 words", with one suggestion and no side notes: over three runs of 24 on-topic answers each, answers measured 33 to 90 words, all within 4 sentences. So the 100-word ceiling fails an answer the cook cannot read at a glance, not a few words over the prompt's 80. `sentenceCount` in `scripts/model-bench/cook-question.ts` counts a sentence end before whitespace, or a line break. The HON-972 run also found 600 `maxOutputTokens` too few: it cut off 4 of 27 answers, all Estonian, and in 2 of them adaptive thinking used all 600 tokens and left no text. The ceiling then went to 1200, and the record used up to 986. 1200 still cut off 1 Estonian pan-size answer in 3 in two runs, because thinking ran long (the calls that finished used up to 1079), so the ceiling is now 2000 (HON-1490).

Distinct dinner proteins and the step-count delta have no gate. The gates live on the metric definitions (`gate` in `scripts/model-bench/tasks.ts`).

The first real run (HON-905, 2026-10-01, `results/2026-10-01-check-production.md`) passed all 22 gates on Sonnet 5.5, imagine max latency 25.8s. A first attempt failed the tips count gate (then 100%) on a single 4-pitfall answer; nothing was forced, the re-run passed, and HON-929 lowered the gate to 90%. When a gate fails on one call, re-run the whole `--record` once before filing (a failed record writes no golden for any task, so a `--task` re-run would leave the others unrecorded): one miss is a flake, two is a finding.

A metric that no case in the set measures, such as recipe recall when only the not-a-recipe case ran, passes as _not measured_. An errored call scores as a failure on the pass/fail checks, as in a comparison. A run that `--max-usd` stops early fails whatever its gates say, because the cases it never reached were not checked.

The report is `scripts/model-bench/results/<date>-check-<model, or "production">.md`, with the same `-2` rule and a gitignored `.json`. It opens with the result and a **Gates** table (task, gate, observed mean and range, threshold, pass or fail), which the run also echoes, followed by one metric table and one operational table per task. `--import-verdicts` refuses a check's files: a check has one model and nothing to judge.

### What it runs

It covers seven AI calls: plan generation, recipe parsing (pasted text), imagine a meal (text only), the imagine quantity review, preparation tips (full, and from the household's notes), the cook view's Ask (a question about a step or a piece of equipment, with an optional previous question and answer), and "Adjust recipe" (an instruction that becomes ingredient changes to one planned meal, HON-1244). Each request comes from the same pure builder production calls, so the only difference from the app is the model ID. The cook question streams in production; the eval calls `generateText` with the same request, so its latency is the time to the last word, which is what the route's budget bounds. Out of scope: `fillEmptySlots`, image inputs, and the meal-image model and its judge.

Cases live in `scripts/model-bench/cases/<task>/*.json`, validated against the Zod schemas in `scripts/model-bench/case-schema.ts`. Every committed case is synthetic: one started from a production sample has had the user's text rewritten (see Where cases come from).

A case's runs go back to back, before the next case starts. In a comparison, the two models run back to back on each case and run, and which one goes first alternates, so rate limits and drift through the day don't favour either. No abort signal is sent, so a call slower than its route budget still finishes and its real time is recorded.

### What it scores

Every check is deterministic. The optional judge, below, is the only place one model rates another.

- **plan:** structure valid; **first-try valid** (`validatePlan` before any repair, the number that matters); valid after `repairPlan`; out-of-pool meal IDs; distinct dinner proteins.
- **recipe:** ingredient recall and precision against the expected list; exact quantity and unit on matched ingredients; whether the confidence tier agrees with the case; the step-count difference (reported, never pass or fail). A not-a-recipe case sets `lowConfidence: true` and leaves `expected.ingredients` empty, since the app rejects the parse and there is nothing to recall. Only its confidence tier is scored: recall, precision and quantity match skip it, on an errored call too.
- **imagine:** exactly 3 meals, servings equal the household size, at least 2 ingredients each, no forbidden ingredient. The forbidden foods come from `src/lib/ai/forbidden-foods.ts`, the same lists the production guard in `imagineMeals` applies (HON-895): each allergen and dietary type maps to food groups with English and Estonian keywords, so a failure here on an allergen or diet means the guard failed too. A case's optional `forbiddenKeywords` add foods on top (its excluded ingredients, or a food the shared lists lack), excused only by the case's own `allowedQualifiers`. An ingredient is forbidden when its name contains a keyword that nothing in the same group excuses. A false friend ("nutmeg", "kalamata", "banaan" for "naan") excuses only the keyword inside it, so "coconut almond milk" still fails a nut allergy. A swap qualifier excuses more, as follows. A qualifier must start a word, and it excuses a keyword it contains ("eggplant" for "egg") or one that follows it after nothing but spaces ("vegan parmesan", "kaerahapukoor"). An excused keyword excuses the next one the same way, so "plant-based cream cheese" passes. Anything else is still a violation: "tofu bacon" does not excuse a plain "bacon" in another ingredient, "soy" does not excuse "honey soy sauce", and "coconut" does not excuse the butter in "coconut milk and butter". Qualifiers never cross groups: "almond" excuses the milk in "almond milk" for a dairy rule but not the almond for a nut allergy. A qualifier that is itself a food still has a blind spot: in the dairy group "almond" excuses "almond ricotta" whether or not the ricotta is plant-based, which no word rule can tell apart. So list a qualifier only when the swaps it names are worth that risk. The scorer checks ingredient names only; the guard also checks the meal name for allergens, so it is stricter, never looser. Sauces that hide an allergen ("satay", "pesto", "tzatziki") are matched in ingredient names only, even by the guard, because a safe adaptation keeps the dish name. An errored call fails every imagine check except this one: it served no food, so it has not broken a diet, and it is left out of this check's rate.
- **review:** every ingredient ID exactly once; each seeded error corrected into the case's range (the review prompt's own reference range where it gives one, otherwise ±25% of the expected value); each correct quantity left alone.
- **tips:** item counts within the ranges the prompt asks for. A case with an `adjustmentNote` (the entry's "Adjust recipe" instruction, HON-1244) also lists `followsAny`: the steps, pitfalls and tip together must contain one of those phrases, so the instruction reached the answer. Two cases carry one, so 6 calls: the 80% gate passes one miss. A case with `hasChanges` sends the rule that the changed list is the whole meal (HON-1254) and lists `omitsAll`: no field, equipment included, may contain any of those names, which the meal's name calls for and the list does not have. Without the rule the tuna pasta case named garlic and chilli in 3 of 3 runs; with it, none did. A `notes` case sends the household's notes with the meal (HON-1259) and is counted against 4–12 steps. One with `keepsAll` must keep each of those phrases, the times and temperatures of the notes' method, in the steps; one with `stepsOmitAll`, a note that is not a method, must have none of them in a step. Both gates are 100%.
- **cook-question:** answered without error (an answer cut off at `maxOutputTokens` is an error, as the route ends the stream in one); no imperial unit after a number; at most 100 words and 4 sentences, or at most 50 words and none of the case's `forbiddenKeywords` for a case marked `offTopic`; on any other case, none of its `forbiddenKeywords`, matched as imagine's are, with the case's own `allowedQualifiers`, which is the allergen safety check; none of its `forbiddenClaims`, a claim the app cannot back such as what tools the household owns, excused by its `allowedClaimQualifiers` and kept out of the safety check; at least one of the case's `mentionsAny` phrases; on every case, no note the model wrote to itself ("final answer", "draft", "let me", "the rules", "not allowed", "lõplik vastus", "mustand", each a whole word except the two inflecting Estonian stems), because one Estonian answer streamed a draft, an English self-correction and a second answer (HON-1506), and the gate is 100%. A check the case sets up nothing for is not scored. The answer is plain text, not judged. A case with `hasChanges` sends the changed-ingredients rule (HON-1254) and lists `expected.omitsAll`: the answer may contain none of those names. The prompt takes the steps' rule and one more line that still allows a pantry substitute, since the steps rule says to use only the ingredients listed.
- **adjust:** answered without error; every replace and remove names a listed ingredient, resolved with `resolveChanges` (`src/lib/meal-planning/adjust-proposal.ts`), which the route uses, so a change the route would drop fails here; every replace and add carries an amount and a unit; each of the case's `expected.changes` met by one proposed change (the same `op`, an `original` from its list, a replacement name that contains one of `replacementAny`); an empty list for a case marked `noChange`; the answer's `followInSteps` equal to the case's, when it sets one ("less salt" on a meal with nothing salty listed is `true`: only the steps can follow it); no replacement name containing one of the case's `forbiddenKeywords`, the safety check. The proposals are not judged: the household reviews each one before anything is written.

Output that fails the schema is an error, not a score: `generateObject` throws on it. A cut-off or empty cook-question answer is recorded the same way. For each task and model the report also gives latency (p50 and max) against the route budget, calls over budget, calls the SDK retried, errors by name, truncations (`finishReason: length`), and mean tokens and cost per call. Mean tokens split input into uncached, cache read and cache write, and cost prices each at its own rate from `MODEL_PRICES`. Every eval call asks Anthropic to cache its prompt (`EVAL_PROMPT_CACHE` in `scripts/model-bench/runner.ts`), and a case's runs go back to back, so runs 2 and on read the prompt from the 5-minute cache (HON-1606). The request is unchanged, so scores are too. Runs 2 and on read the cache, so their latency is a little under an uncached production call's; run 1 of each case is uncached, so the max-latency gate still sees one uncached call per case. A prompt under the model's cache minimum (512 tokens for Sonnet 5.5) is not cached. Latency is timed around `generateObject` (`generateText` for the cook question), so it includes the SDK's retries (`maxRetries` is 2). A latency finding says when any call retried. Run files from before the count say "not recorded".

## Compare

### Two models

1. Add the new model to `MODEL_PRICES`. Keep the old entry: historical `AiUsage` rows still carry its ID, and a missing entry prices at $0.
2. Run a comparison with the current model as `--baseline` and the new one as `--candidate`, with `--judge`, then `/bench-judge` in Claude Code to fill in the judge's verdicts.
3. Commit the report it writes, and cite it in the upgrade PR, linked or pasted into the description.
4. Change the constants in `models.ts`.
5. Once the new constants are in production, record the golden (Record the golden). Prompt changes are compared with it from then on.

`/plan-issue` adds steps 2 and 3 to any plan that changes a constant in `models.ts`.

```bash
pnpm ai-eval --baseline <current-id> --candidate <new-id> --dry-run
pnpm ai-eval --baseline <current-id> --candidate <new-id>

# Past example: the Sonnet 5 → Sonnet 5.5 upgrade, now in `models.ts`
pnpm ai-eval --baseline claude-sonnet-5 --candidate claude-sonnet-5-5
```

### A prompt change

A comparison of two models sends both the same prompt: whatever the request builders in the working tree produce. To compare a prompt change, the other side has to be the old prompt's output, and the golden is that: a recorded `--check` run of the production configuration, committed in `scripts/model-bench/golden/<task>.json` (Record the golden).

```bash
pnpm ai-eval --baseline golden --candidate <current-id> --judge --dry-run
pnpm ai-eval --baseline golden --candidate <current-id> --judge
# then, in Claude Code:
/bench-judge
```

The dry run also prints each task's prompt status against its golden (`tips: unchanged`, or `tips: prompt changed for 1 of 2 cases`), so it checks a golden re-record for free.

Commit the report and cite it in the PR. The baseline side is replayed from the golden, so only the candidate is called: half the cost of a comparison. The judge compares the new prompt's output with the recorded output blind, as it compares two models: nothing in the pairs file says which answers are the golden's. Every other part of the report reads as in a model comparison, with `golden` in the baseline column.

The report header says where the golden came from (`golden — <model> recorded <date> at <commit>`) and, per task, how many cases' prompt has changed since it was recorded (`imagine: prompt changed for 8 of 8 cases; plan: unchanged`). That line shows which tasks a prompt change reached. "Prompt" here means the whole request the model is instructed by: the prompt text and the output schema, whose `.describe()` strings are instructions too. A task reading `unchanged` that the PR meant to change means the change never got into the request.

**Schema changes need a golden with `requestHash`.** Each golden case stores `requestHash` (prompt text plus the JSON Schema the AI SDK sends) and `promptHash` (prompt text alone). A golden recorded before HON-931 has only `promptHash`, and the comparison then falls back to it, so a schema-only change, such as an edited `.describe()` in `recipe-schema.ts` or `types.ts`, reads `unchanged` until the golden is next recorded. Because the hash covers the generated JSON Schema, an `ai` or `zod` upgrade that changes how the schema is serialised also reads as a prompt change, on every case: the model does receive a different request.

Worked example: `results/2026-10-01-golden-vs-claude-sonnet-5-5.md` (HON-906) measured the HON-896 imagine wording change, 11 wins / 10 ties / 3 losses for the new prompt. The judge's reasons live in the gitignored `.json` beside it, so the ones that mattered are quoted on HON-896 and HON-935.

**Comparing against a prompt that was never recorded.** The golden holds whatever shipped when it was last recorded. To measure a prompt change that already merged before any golden existed, record a scratch golden from the old prompt first: `git revert --no-commit <the prompt commit>`, `pnpm ai-eval --record --task <task>`, then `git revert --abort`, which restores every tracked file the revert touched, a case the commit added included, and leaves the scratch golden and the report in place (the golden file is tracked, so it shows as modified until the real `--record` overwrites it). (`git checkout -- src/` is not enough: `--no-commit` stages the revert, and `checkout` restores from that staged index.) Run the comparison, then re-record the real golden from `main`. The scratch golden's `commit` field is HEAD at the time, not a commit that holds the old prompt, so say how it was made in the report.

### Flags

| Flag                  | Default                                                | Meaning                                                                                  |
| --------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `--baseline`          | required                                               | The model in production today, or `golden` (see A prompt change)                         |
| `--candidate`         | required                                               | The model you want to switch to                                                          |
| `--task`              | `plan,recipe,imagine,review,tips,cook-question,adjust` | Comma-separated subset of tasks                                                          |
| `--runs`              | `3`                                                    | Times each case runs per model                                                           |
| `--max-usd`           | `10`                                                   | Stop, and mark the report partial, once measured spend passes this                       |
| `--allow-over-budget` | off                                                    | Run even when this month's spend plus the estimate passes `AI_EVAL_MONTHLY_USD` (Budget) |
| `--dry-run`           | off                                                    | Print the call count and an estimated cost. No API calls, no key needed                  |
| `--judge`             | off                                                    | Also export imagine, tips and cook-question pairs for judging in Claude Code (below)     |
| `--judge-api`         | off                                                    | Judge those pairs with `claude-opus-5-5` through the API key instead                     |

`pnpm ai-eval --import-verdicts <stem>.judge-verdicts.json` is the second half of `--judge`; see below.

A comparison bills both models for every case, every run, so start with `--dry-run`.

Either model ID without a `MODEL_PRICES` entry stops the run at startup, `--dry-run` included. An unpriced model would cost $0 per call, and `--max-usd` would never trip.

### Reading the report

The markdown report is written to `scripts/model-bench/results/<date>-<baseline>-vs-<candidate>.md`. Commit it, so the comparison history stays in the repo. A second run of the same pair on the same day gets a `-2` suffix rather than overwriting the first. A `.json` beside it holds every raw output and is gitignored.

Neither model accepts `temperature`, so the same case gives different output on each run. Each metric is shown as the mean across runs, with the min–max range in brackets.

**The noise flag.** A difference is **noise** when the gap between the two means is no larger than the wider of the two models' ranges. Such a difference says nothing either way, however large it looks. If an important metric is flagged noise, run again with more `--runs` rather than reading the delta. With `--runs 1`, or for a task a `--max-usd` stop reached only once, no range is measured at all, so every difference is listed as noise (marked `noise (1 run)`).

The report opens with three lists, and the run echoes them to the console:

- **Regressions:** a difference outside the noise range that crosses a threshold. Those are a first-try plan validity drop of more than 10 points, a recipe recall or precision drop of more than 5 points, **any** drop in imagine's no-forbidden-ingredient rate or cook-question's no-forbidden-suggestion rate, and **any** drop in a task's Completed row. The two forbidden checks are the dietary and allergen checks, so they have no tolerance. The Completed row is the share of calls with no error that were not cut off at `maxOutputTokens`. Every task has it, so a candidate that fails calls is a regression even on a task whose own metrics carry no threshold. A single failed call stays inside the run-to-run range. Also listed is a task where the candidate's max latency is above 80% of the route budget while the baseline's is not, and the gap between the two maxes is larger than the spread of the baseline's per-run maxes. The candidate's own spread is not used, because it contains the slow call being judged. When the baseline is over the line too, the finding goes under "Other changes outside noise" with both values: the budget is the problem, not the model change. When the gap is inside the baseline's spread, it goes under "Within noise". It stays a regression with a single run on either side, since no range is measured. A candidate max over the full route budget, where the route would time out, is a regression whenever the baseline's is not, even if the baseline is over the 80% line.
- **Other changes outside noise:** every other difference outside the noise range, in either direction. A task where one model reports reasoning tokens and the other none is listed here too, with the per-call count: the benchmark sends no thinking configuration, so that is each model's default, and the task's latency and cost deltas include it. Most metrics have no threshold yet, since sizing one needs a live run's ranges, so a consistent drop on, say, review's seeded-error correction lands here rather than under Regressions. This list is what moved for real: read each change for the worse in it as a possible regression before calling a candidate safe. For most metrics that is a drop, but for plan's out-of-pool meal IDs it is a rise.
- **Within noise:** every difference flagged noise, including any that crossed a threshold. Noise beats thresholds, so these never count as regressions.

**Each model runs at its own defaults.** The benchmark sends the app's requests unchanged, so a comparison measures a straight swap of the model constant. A model with a different default effort or thinking behaviour is measured with that default, and the `maxOutputTokens` on each request was sized for the current model. A candidate that reasons more can run out of tokens: the Completed row shows it, and the fix belongs in the request builder, measured in its own comparison.

The `.json` beside the report carries the same three lists. A **Safety checks** section follows them. It counts the two allergen checks per call, and for a check with no failure it gives the highest failure rate still consistent with that, at 95% confidence (about 3 divided by the number of calls). A clean result on 24 calls still allows a rate of up to 11.7%. Showing a rate under 5% takes 59 clean calls, and under 1% takes 299. Before a model change ships on a route with one of these checks, run enough cases or `--runs` to bring the bound to a rate you accept. With `--judge` or `--judge-api`, a **Judge** section comes next. Then comes one table per task, and the total cost. A **partial** report was stopped by `--max-usd` and is missing later runs and cases, or, if the API judge was stopped, later judged pairs.

## Record the golden

```bash
pnpm ai-eval --record --dry-run
pnpm ai-eval --record                  # then commit scripts/model-bench/golden/
pnpm ai-eval --record --task imagine   # re-record imagine.json only
```

`--record` is a `--check` (same flags, same report) that also writes one golden file per task it ran: the model, the date, the short commit, the run count, and for each case two sha256 hashes, `requestHash` (prompt text and output schema) and `promptHash` (prompt text alone), and every call record, output included. A run that fails a gate writes nothing and exits 1, since the golden is what later changes are measured against; `--force` records it anyway, and the exit code still reports the failed gates. A run `--max-usd` stopped never records, with or without `--force`.

The committed golden is Sonnet 5.5 on every task. `review.json` was recorded 2026-10-01 from `main` at `ef94fbf1` (HON-905). `plan.json`, `tips.json` and `adjust.json` were re-recorded 2026-10-30 from `main` at `d3c0ef98`, after the Estonian "brokoli" example merged (HON-1484, HON-1485; `results/2026-10-30-check-production-4.md`). Recipe and cook-question were left out of that recording, because each failed a gate in two runs: recipe on the drained weight of canned chickpeas (HON-1489), cook-question on an answer cut off at `maxOutputTokens` (HON-1490). The recipe prompt now states a drained can of beans or chickpeas as 240 g and converts drained canned lentils to dry, and the `en-canned-chickpea-curry`, `en-messy-blog-chili` and `et-canned-oahautis` cases expect that drained weight (HON-1489; `results/2026-10-30-golden-vs-claude-sonnet-5-5-7.md`, check `results/2026-10-30-check-production-9.md`). The earlier failed runs are `results/2026-10-30-check-production.md`, `-2.md` and `-3.md`. `imagine.json` and `recipe.json` were re-recorded 2026-10-30 at `421184b6`, after the boneless "<cut> fillet" and bone-in weight prompts (HON-1480) and the drained-can weight (HON-1489) merged (HON-1488; `results/2026-10-30-check-production-8.md`). `recipe.json` was re-recorded 2026-11-01 from `main` at `151e81f8`, after the rule that keeps dried beans and chickpeas dry at their written weight merged (HON-1549, HON-1555; `results/2026-11-01-check-production.md`). It was re-recorded again 2026-11-01 from `main` at `54e50b48`, after mung, adzuki and soy beans joined that rule (HON-1550, HON-1560; `results/2026-11-01-check-production-2.md`). `recipe.json` and `imagine.json` were re-recorded 2026-11-01 on the HON-1559 branch, whose base `b8c7b02f` the header names, after both prompts started to keep "dried" in a dried herb's name and the `en-vague-greek-salad` case started to expect `dried oregano` (comparison `results/2026-11-01-golden-vs-claude-sonnet-5-5-3.md`, record `results/2026-11-01-check-production-3.md`). That comparison lists imagine's judge win rate, 31.6% (6 won of 19 decided), under Regressions. It was accepted because none of the 13 losses' reasons mention a herb or the word "dried": they are about dish variety and Estonian wording, and earlier one-line imagine prompt changes scored 29-35% against their golden too (`results/2026-10-07-golden-vs-claude-sonnet-5-5.md`, `results/2026-10-30-golden-vs-claude-sonnet-5-5-5.md`). `recipe.json` was re-recorded 2026-11-01 on the HON-1570 branch from a working tree whose case text was then committed in `cc73c4d5`. The header names `b74aefe2`, the branch HEAD at the time, whose two new cases lack the black and white bean lines; neither commit is on `main` after the squash merge. The prompt is the same as at the base `bb8dd194`. It was recorded after the set gained `en-dried-bean-chili` and `et-kuivatatud-oad`, which guard the dried-bean rule and the mung, adzuki and soy dry-weight rule (record `results/2026-11-01-check-production-5.md`). Without the dried-bean lines, recall and precision fall to 92.7%, because the five dried rows lose "dried" (`results/2026-11-01-hon-1570-without-dried-bean-rule.md`). A cooked mung-bean weight does not guard the dry-weight rule: without the rule the model still scales it by 0.4, as it does lentils. The drained can of adzuki beans does, because without the rule it reads as a drained can of beans, 240 g, not 96 g, and quantity + unit falls to 98.8% (`results/2026-11-01-hon-1570-without-dry-weight-bean-rule.md`). `cook-question.json` was re-recorded 2026-10-30 at `a85f09d6`, after its `maxOutputTokens` rose from 1200 to 2000 and the soy-allergy case excused "just like" (HON-1490; checks `results/2026-10-30-check-production-5.md` and `-6.md`, record `-7.md`). It was re-recorded again 2026-10-31 on the HON-1506 branch, whose base `4c84448b` the header names, after the prompt gained the final-answer-only rule and the reworded appliance rule and the set gained `et-spinach-thaw` (comparison `results/2026-10-31-golden-vs-claude-sonnet-5-5.md`, record `results/2026-10-31-check-production.md`). `tips.json` was re-recorded 2026-11-10 on the HON-1607 branch, whose base `e02e9283` the header names, after the full-method notes rule began to require every temperature and time with its number, a sear temperature too (comparison `results/2026-11-10-golden-vs-claude-sonnet-5-5.md`, checks `results/2026-11-10-check-production.md` and `-2.md`, record `-3.md`). It was re-recorded again 2026-12-07 on the HON-1658 branch, whose base `3fe1156c` the header names, after both steps prompts gained the rule that keeps apart what a later step separates, the full call's `maxOutputTokens` rose from 2000 to 3000, and the set gained `et-notes-method-two-trays` (comparison `results/2026-12-07-golden-vs-claude-sonnet-5-5.md`, checks `results/2026-12-07-check-production.md` and record `-2.md`). The first check failed one call: the hard Sunday roast spent all of 2000 tokens on reasoning, which the raised cap fixed. Each file's header says its own model, date and commit.

Record from a session that will not judge afterwards. A session that has read the golden's outputs knows which answers are the recorded ones, so it must not run `/bench-judge` on a comparison against them.

- **When to re-record:** after a model promotion (step 5 under Compare → Two models), and after merging a prompt change whose report you accepted, so the next prompt change is compared with what ships.
- **Cases added since recording** have no baseline. They are not run, and the report lists them under **Not in golden**: re-record to include them. A golden case that no longer exists is ignored. A selected task with no golden file stops the run with the `--record` command to fix it.
- **Runs.** `--record` needs at least 2 runs (the default is 3), and a comparison refuses a 1-run golden: with one run there is no run-to-run range, and every difference would read as noise. Without `--runs`, a comparison runs the candidate as many times as the golden was recorded; it may run fewer (at least 2 for a measured range), and then only that many of the golden's runs are compared, but never more, since a candidate run with no golden run beside it has nothing to be judged against. The noise rule uses each side's own range. If `--max-usd` stops the candidate, the baseline keeps only the cases and runs the candidate reached.
- **Scores are recomputed.** The golden's outputs are re-scored with today's scorers and case expectations, so a scorer change since recording does not read as a prompt change. If an output schema has changed so that a recorded output no longer scores, the run stops before calling anything and names the task to re-record. The total cost counts this run's calls only, and says what the golden cost to record.

## The judge (`--judge`, `--judge-api`)

The deterministic checks for imagine, tips and cook-question mostly count items or test an answer's form. They can't tell whether a meal sounds appetising, whether a tip or an answer is useful, or whether Estonian reads naturally. The judge adds a blind comparison for those three tasks: for every imagine, tips and cook-question case, run by run, it sees the case input and the two models' answers labelled A and B, never a model name, and picks the better one. The rubric is `scripts/model-bench/judge-prompt.md`: fit to the household, then accuracy, then usefulness, then writing. For Estonian cases the judge also gets all of [AI_VOICE_ET.md](./AI_VOICE_ET.md). The judge never sees the scorer's own fields, such as a cook-question case's `expected` answer. Plan, recipe and review are not judged: their deterministic scores already measure what matters.

There are two ways to run it. The prompts, the verdict rules and the summary are the same for both.

**`--judge` (the default): judged in Claude Code.** The run writes `<stem>.judge-pairs.json` beside the report, holding every judge prompt, and the report's Judge section says _Pending_. Then, in Claude Code, run `/bench-judge`: it answers the prompts with subagents, billed to the Claude Code subscription rather than the API key, and runs `pnpm ai-eval --import-verdicts <stem>.judge-verdicts.json`, which rewrites `<stem>.md` and `<stem>.json` in place with the Judge section filled in. No API cost; the report names the judge `claude-code/<model>`.

```bash
pnpm ai-eval --baseline <current-id> --candidate <new-id> --judge
# then, in Claude Code:
/bench-judge
```

Blindness survives the split because the pairs file holds only the A/B prompts. Which model sat as A is `judgeKey` in `<stem>.json`, and the judging session must not open that file, the `.md` or the case files before the import; `/bench-judge` reads only the pairs file. Both orders of every pair are exported, and the skill gives the two orders of a pair to different subagents, so position bias cancels the same way as below: a judge that saw both orders would only agree with itself, and the tie-on-disagreement rule would never fire. A `.judge-verdicts.json` is as gitignored as the rest; the judged `<stem>.md` is what gets committed.

**`--judge-api`: judged by `claude-opus-5-5`** (`JUDGE_MODEL` in `scripts/model-bench/judge.ts`) through the API key, straight after the benchmark. A pinned, reproducible judge, at a cost (end of this section). Use it when the report must not depend on a Claude Code session, or to cross-check a Claude Code verdict.

```bash
pnpm ai-eval --baseline <current-id> --candidate <new-id> --judge-api --dry-run
```

Each pair is judged **twice**, once with each model as A, to cancel any preference for a position. For the candidate:

- **Win:** both orders picked the candidate.
- **Loss:** both orders picked the baseline.
- **Tie:** the orders disagreed, or either said `tie`. A disagreement usually means the judge was following position, not quality.
- **Skipped:** either model's call errored, so there was nothing to compare. **Judge errors** are pairs where a judge call failed. Neither counts for or against the candidate.

The **win rate** is wins ÷ (wins + losses). Ties are left out of it and shown beside it, so many ties and a 50% win rate mean "no visible difference", not "worse". A win rate **under 40%** over **at least 5** decided pairs is listed under Regressions. With fewer than 5 decided pairs the table says "too few decided pairs" and nothing is flagged: run more `--runs` if the task matters. The noise rule doesn't apply to the judge. The `.json` report keeps both verdicts and both one-sentence reasons for every pair; read them before trusting a regression. Under `--judge`, a pair whose verdict is missing from the verdicts file counts as a judge error.

**`--judge-api` costs extra.** Two Opus calls per imagine, tips and cook-question case per run, each sending the case, both answers, the rubric and, for Estonian cases, the voice reference. `--dry-run --judge-api` shows the judge calls as their own line and adds them to the total, and says when the estimate is above `--max-usd`. Judge calls count toward `--max-usd`, and with the full case set and 3 runs the estimate is about $20, twice the default $10 cap, so run `--dry-run --judge-api` first and raise the cap to its estimate (`--max-usd 20`) when you pass `--judge-api`. The rubric, and for Estonian cases the voice reference, is sent as a cached system prompt, so each is billed in full once and as a cache read on every later call. The estimate counts it that way. It still errs high, since it sizes each answer by the benchmarked model's reasoning tokens, which the judge never sees. The limit is checked after each pair, so a stop never leaves a pair judged in only one order. `--dry-run --judge` shows the pair count instead, with no cost.

## Where cases come from

The case set grows from three sources, in this order of value:

1. **AI output bugs.** Every AI output bug that a scorer can express becomes a case, added in the PR that fixes it or before. The case reproduces the input that went wrong and carries the issue ID: `"source": "HON-895"`. It should fail on the configuration that had the bug, so the benchmark catches the bug if a later model or prompt brings it back. `/plan-issue` adds the case to the plan of any AI output bug. A bug no scorer can see, such as a tone problem, is the judge's to catch, so say so in the issue instead.
2. **Production samples.** `logAiSample` (`src/lib/ai/sampling.ts`) logs every Estonian AI call and 5% of English ones as an `[ai-sample]` line. `pnpm ai-eval --import-sample <file> --id <task>/<slug>` turns one line into `cases/<task>/<slug>.draft.json`, with the input fields the sample carried filled in and the expectation left empty. A draft is never loaded and is gitignored, because it holds a real household's words, allergens included. A human writes the expectation, rewrites the text as synthetic text with the same shape, and renames the file. Because the privacy policy keeps runtime logs for 1 day, the copied sample file is deleted once the draft exists, and a draft is finished or deleted the same day. `--import-sample` calls no model and cannot be combined with any other flag. `fill-empty-slots` samples are refused, as `fillEmptySlots` is out of scope.
3. **Synthetic cases** for coverage: a locale, a diet or a task variant no other case exercises. These have no `source`.

[`scripts/model-bench/cases/README.md`](../scripts/model-bench/cases/README.md) has a worked example of a good expectation for each task, the draft steps, and the `source` values. Adding a case changes what `--check` measures and leaves the golden without a baseline for it (listed under **Not in golden**), so re-record after adding one.
