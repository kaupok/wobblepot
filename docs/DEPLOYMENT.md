# Deployment Guide

Complete guide for deploying Wobblepot to staging and production environments.

## Table of Contents

- [CI Pipeline](#ci-pipeline)
- [Production Deployment Process](#production-deployment-process)
  - [Deployment Flow](#deployment-flow)
  - [Why This Process?](#why-this-process)
  - [Vercel Configuration](#vercel-configuration)
  - [Rollback Procedure](#rollback-procedure)
  - [Security incidents and data breaches](#security-incidents-and-data-breaches)
  - [Scheduled jobs (cron)](#scheduled-jobs-cron)
  - [Global meal illustrations](#global-meal-illustrations)
  - [Meal hue backfill](#meal-hue-backfill)
  - [Meal footprint backfill](#meal-footprint-backfill)
  - [Library preparation steps](#library-preparation-steps)

## CI Pipeline

Every PR and every push to `main` runs the following checks in GitHub Actions (`.github/workflows/ci.yml`). Docs-only changes run them too, because a required status check has to come from a workflow that cannot be skipped (HON-584). The checks run as parallel jobs (HON-1177), so a green run takes as long as the slowest job, not the sum of all of them. Within a job the steps run in the order listed:

**`Static checks`** — one of the two jobs that check out the full git history:

- `scripts/check-migrations-immutable.sh` - Applied migrations are unchanged (the PR diff, and the whole tree on `main`)
- `pnpm lint` - ESLint rules
- `pnpm format:check` - Prettier
- `pnpm type-check` - TypeScript type checking
- `pnpm lockfile:check` - Pinned dependency resolutions (HON-595)
- `pnpm coverage:ratchet` - No coverage threshold went down (PRs only; see the coverage gate below)
- `pnpm stories:check` - Every component has a colocated story
- `pnpm file-size:check` - No code file over 5,000 tokens, or over its cap in `scripts/file-size-allowlist.txt` (HON-1241); on PRs, `--base` also fails a raised cap or a new entry
- `pnpm knip` - No unused file, export, type or dependency (HON-1622); the exceptions and their reasons are in `knip.config.ts`
- `pnpm db:validate` - Seed data
- `scripts/check-smoke-specs.sh` - `@smoke` specs are staging-safe
- `pnpm audit --audit-level critical` - Dependency advisories (last, because it is the only step that calls the npm registry)

**`Destructive migrations`** — PRs only, the other full-history job, and it never fails the PR (HON-1512). `scripts/check-destructive-migrations.ts` reads each migration the PR adds and flags every statement that drops, deletes or rewrites data: `DROP TABLE`, `DROP COLUMN` (also `ALTER TABLE … DROP "col"` without the keyword), `DROP TYPE`, `DROP SCHEMA`, `DROP SEQUENCE`, `TRUNCATE`, `DELETE FROM`, `UPDATE … SET` (also `ON CONFLICT DO UPDATE SET`), `ALTER COLUMN … TYPE`, `RENAME`. Comments and quoted text do not count; `DROP INDEX`, `ALTER INDEX … RENAME`, `ALTER TABLE … DROP CONSTRAINT` / `DEFAULT` / `NOT NULL` / `IDENTITY` / `EXPRESSION`, `CREATE` and `ADD COLUMN` are not flagged. On a match, the job summary lists the statements and the PR gets the `destructive-migration` label, so the reviewer checks the migration for expand/contract ([`GIT_WORKFLOW.md`](./GIT_WORKFLOW.md) → Migration Immutability). A data fix (`UPDATE` of seeded rows) is flagged too: the label asks for a look, not a change. The job is not part of `Lint, Type Check & Test`.

CI runs lint, format check and type check with a cache (HON-1181): ESLint and Prettier through `--cache --cache-strategy content`, tsc through its cached `tsconfig.tsbuildinfo`. A warm run re-checks only the files that changed. A push to `main` drops the ESLint cache and lints every file, because `shadcn/no-restyle` reads imported component files that the cache does not track. The flags are in `ci.yml`, not in the scripts, so a local run writes no cache files.

**`Unit tests (1/3)`, `Unit tests (2/3)`, `Unit tests (3/3)` and `Unit tests`** — no database service. `vitest.setup.ts` answers the MCP resource seed that loading `src/lib/auth.ts` runs (HON-1183), and the `unit-db` Vitest project runs `*.db.test.ts` against PGlite, an in-process Postgres, after applying `prisma/migrations` (HON-1186). The suite runs in three shards in parallel, because one run was the slowest CI job (HON-1203, HON-1408):

- `Unit tests (1/3)`, `Unit tests (2/3)` and `Unit tests (3/3)` - `pnpm test:coverage --shard=<n>/3 --reporter=default --reporter=blob`: the `unit`, `unit-node` and `unit-db` projects, split by file. Each shard uploads its blob report, which holds its coverage. A shard sets `COVERAGE_SHARD`, so it does not check the thresholds: it covers about a third of the files and would fail them.
- `Unit tests` - `vitest --merge-reports --coverage` merges the three blob reports and checks the coverage gate on the merged result. It runs only when all three shards pass; a failed shard fails `Lint, Type Check & Test` on its own result.

Vitest splits shards by file, so one slow file can make one shard much slower than the others. When a shard nears `E2E`'s time, compare the shard durations in the run. A fourth shard does not help while `Storybook` and `E2E` take as long as a shard (HON-1408).

**Coverage gate (HON-1192).** `vitest.config.ts` → `coverage.thresholds` holds four numbers: lines, functions, branches and statements. Each is the coverage measured on `main`, rounded down. A merged report under any of them fails the `Unit tests` merge job, and so `Lint, Type Check & Test`, so a change that deletes tests or adds untested code shows up as a red check. The report leaves out `src/generated/**`, stories, `src/stories/**` and `scripts/**`.

- **Raise each threshold by at least one point a month.** Run `pnpm test:coverage` on `main` and set each threshold to the measured number, rounded down. When a number has not risen by a point, add tests until it has.
- **Lower a threshold only in a PR that says why.** `pnpm coverage:ratchet` in `Static checks` compares the thresholds with the PR base and fails when one went down. A line `Coverage threshold lowered: <why>` in the PR body lets it pass. The check reads the body from the event that started the run, so after you edit the body, push a commit: a re-run reads the old body.

**Lockfile gates (HON-595).** `pnpm audit --audit-level critical` and `pnpm lockfile:check` run in `Static checks`. The second asserts specific resolutions in `pnpm-lock.yaml` that were cleared by hand, because `pnpm update` or a regenerated lockfile can silently undo them. When it fails, re-dedupe or upgrade the dependency that pulls the bad version, or edit the pin in `scripts/check-lockfile-pins.ts` and say why in its `why`. Do not add a `pnpm.overrides` entry: an override hides the underlying spec instead of detecting drift. Dependabot alerts are on and security-update PRs are off; see docs/GIT_WORKFLOW.md → What Enforces What.

**Peer rules (HON-1293).** `pnpm.peerDependencyRules.allowedVersions` in `package.json` accepts a version on one peer edge. It changes no resolution, so it is not an override. Each entry, and why:

- `tsconfck>typescript: 6`: `tsconfck` 3.1.6, pulled in by Storybook's `vite-tsconfig-paths`, declares an optional `typescript@^5` peer, and no release admits 6. Remove the entry when `tsconfck` widens the range or `pnpm why tsconfck` is empty.

**`Storybook`**:

- `pnpm test-storybook:ci` - Storybook a11y gate
- `pnpm build-storybook` - Static Storybook build (gate for the GitHub Pages deploy)

**`E2E`** — with a Docker Postgres sidecar:

- `pnpm prisma migrate deploy` and `pnpm db:seed` - Prepare the sidecar database
- `pnpm test:e2e --grep-invert=@ai` - Playwright E2E tier 1

**`Lint, Type Check & Test`** — runs no check itself. It waits for the four jobs above and is red when any of them is not green. It keeps the name of the old single job, because the `/merge` and `/auto-implement` settle polls wait for a check with that name.

**`Vercel env-var drift audit`** — `pnpm env:audit --strict`, independent of the jobs above (see [ENVIRONMENT_SETUP.md](./ENVIRONMENT_SETUP.md) → "Drift audit")

**Important notes:**

- **`Lint, Type Check & Test` is a required status check on `main`** (HON-584). A red or missing check makes `gh pr merge` fail, which is what stops an unattended orchestrator merge. `enforce_admins` is off, so a repository admin can still merge past a known-bad check with `gh pr merge --admin` and should say why in the PR. The other checks stay advisory; see [GIT_WORKFLOW.md](./GIT_WORKFLOW.md) → "What Enforces What" for the reasons and the override procedure.
- CI builds the app as part of the E2E step (Playwright starts `pnpm build && pnpm start`). Vercel builds each deployment separately
- The static Storybook publishes to GitHub Pages (<https://kaupok.github.io/wobblepot/>) from every `main` push that touches a build input — `.github/workflows/deploy-storybook.yml`. It is a docs surface only and sits outside the production release path below
- Locally: `pnpm test:e2e` runs against `pnpm dev`; see [`tests/e2e/README.md`](../tests/e2e/README.md) for details

## E2E testing tiers

See [`tests/e2e/README.md`](../tests/e2e/README.md) for the authoritative tier
definitions. Summary for deployment decisions:

1. **CI E2E** — runs on every push/PR against a Docker Postgres sidecar. Every
   spec **except `@ai`** (`ci.yml` runs `--grep-invert=@ai`). A failure turns
   the PR check red; it does not block the merge until HON-584 makes the check
   required.
2. **Staging-smoke** (`.github/workflows/staging-smoke.yml`) — runs after the
   staging DB-migration workflow succeeds on `main`, and on manual dispatch.
   Executes `@smoke`-tagged specs against `https://wobblepot.dev`. **Failure
   blocks production promotion**: the production deploy workflow below ships
   only a commit with a green staging-smoke run on `main`, and fails before
   any migration otherwise. It has no schedule: the 6-hourly probe was removed
   on 2027-01-01 to stop waking staging, so nothing tests staging while `main`
   does not move. Run `gh workflow run staging-smoke.yml` for a probe.

The `@ai` specs are in no tier: they call Claude for real, so no tier and no
deploy step runs them, and they never run against a mock. A developer runs them
on demand with `pnpm test:e2e:local --ai`, for example while changing meal-plan
generation, swap or pantry deduction. Meal-plan generation has **no automated
end-to-end gate**; for now the maker's household, which plans its meals on
production, is the check (HON-1640).

## Production Deployment Process

A human starts each production deploy. One workflow, `deploy-production.yml`, then ships one commit: it migrates the database and deploys the code from that commit, in that order (HON-1507).

### Deployment Flow

1. **Develop and merge to main**
   - Create PR with your changes
   - Merge to main after approval and CI passes
   - Staging auto-deploys and auto-migrates (via GitHub Actions)

2. **Test in staging**
   - Verify changes work correctly in staging environment
   - Test all affected functionality
   - Check for any migration issues

3. **Confirm staging smoke is green**
   - The [staging-smoke workflow](https://github.com/kaupok/wobblepot/actions/workflows/staging-smoke.yml) runs after each staging deploy
   - Production ships only a commit with a green staging-smoke run; step 4 checks this and refuses any other commit

4. **Deploy to production** (when ready):

   **a. Run the Deploy production workflow**
   - Go to: [GitHub Actions](https://github.com/kaupok/wobblepot/actions/workflows/deploy-production.yml), or run `gh workflow run deploy-production.yml`
   - Click "Run workflow". Leave `sha` empty to ship the newest `main` commit with a green staging-smoke run. To ship a specific commit, put its SHA (full or short) in `sha`, or run `gh workflow run deploy-production.yml -f sha=<sha>`
   - Leave `confirm_destructive` off. Set it only for a run that `destructive-check` held, after you read the list it printed and decided the statements are safe. Dispatch again with the held commit pinned, `gh workflow run deploy-production.yml -f sha=<held sha> -f confirm_destructive=true` (the error line prints this command). A re-run keeps the old inputs, and without `sha` the pick can choose a newer commit whose list nobody read, so the job refuses `confirm_destructive` with an empty `sha`. The statements are safe when the code that read the dropped or renamed data is already live without it, or the `UPDATE` / `DELETE` touches only rows you mean to change. A code rollback cannot undo these statements; recovery is Neon point-in-time restore ([`RUNBOOKS/database-recovery.md`](./RUNBOOKS/database-recovery.md))
   - The run has four jobs, each waiting for the one before:
     - `pick` resolves the commit (`scripts/pick-production-sha.ts`). It fails when the commit has no `success` run of `staging-smoke.yml` that the staging migrations workflow triggered. A `skipped` run (the staging migrations failed), a `failure`, and a scheduled or dispatched run do not count: only the migration-triggered run proves the commit also migrated on staging. The pick reads the commit from the smoke run's name (`Staging smoke <sha>`), because the run's own `head_sha` is `main` HEAD when it started. It also requires the run's `Staging served the named commit` step to have succeeded: smoke accepts staging serving a newer commit, and such a run tested that newer commit, not the named one. The job log and the run summary name the commit and its smoke run
       - **A cancelled smoke run.** The `staging-smoke` concurrency group keeps one run in progress and one pending, and a third arrival (a push or a manual dispatch) cancels the pending run. That commit then has no green run: an empty `sha` ships an older green commit, and `sha=<that commit>` fails with `cancelled (<run url>)`. Find the run with `gh run list --workflow "Staging smoke" --status cancelled`
       - Re-run it with `gh run rerun <run id>` only while staging serves that exact commit (`curl -s https://wobblepot.dev/api/status | jq -r .commitSha`). The rerun keeps the `workflow_run` event and the run name, so the pick accepts its `success`. But it polls live staging again: when staging serves a newer commit, the `Staging served the named commit` step is skipped and the pick rejects the rerun
       - Otherwise ship a newer commit, which gets its own smoke run. When that commit's staging migration failed, its run is `skipped` and a rerun cannot help: fix forward with a new migration (see [`GIT_WORKFLOW.md`](./GIT_WORKFLOW.md) → Migration Immutability)
     - `destructive-check` holds destructive migrations (HON-1512). It lists the migrations the picked commit adds over the live one, which is the commit of the `ACTIVE` Production deployment record, and runs the PR check's patterns on them. On a match it prints the list, writes it to the run summary, and fails, so `migrate` never starts. With no `ACTIVE` record it checks every migration, so the run holds on old migrations too; read the list and confirm once
     - `migrate` calls `deploy-db-migrations-production.yml` at that commit
     - `deploy` deploys the same commit to Vercel and writes the GitHub deployment record. It does not start when `migrate` fails
   - The `migrate` job also executes `pnpm db:seed` against production. It reads each seeded table once and writes only what differs from the seed data (`prisma/seed-sync.ts`), so a deploy with no seed change sends reads only. It creates any seeded ingredient, meal or translation that is missing and rewrites a seeded translation that drifted, but it re-asserts only a few fields on existing base rows: an existing ingredient has `gramsPerPiece`, `measuredByVolume` and `pieceDisplay` re-asserted, and an existing meal's name and components are never updated. Renaming a seeded row therefore needs a migration (see [`RUNBOOKS/translation-maintenance.md`](./RUNBOOKS/translation-maintenance.md) → "The seed re-asserts translations" and "Renaming a seeded ingredient or meal")
   - Check the run summary for the deployment URL
   - `deploy-db-migrations-production.yml` can still be dispatched on its own, for a migration-only run such as a step of [`RUNBOOKS/database-recovery.md`](./RUNBOOKS/database-recovery.md). A dispatch checks out `main` HEAD and deploys no code. It skips `destructive-check`: the person who dispatches it is the confirmation

   **b. Verify production**
   - Check production site is working
   - Monitor logs for any errors
   - Verify database changes are reflected
   - [GitHub → Environments → Production](https://github.com/kaupok/wobblepot/deployments/Production) shows the deployed commit with a green check

### Why This Process?

Production deployments from main are **disabled via Vercel's Ignored Build Step** to prevent:

- Code deploying before database migrations complete
- Schema mismatches causing runtime errors
- Production downtime from race conditions

The deploy workflow's `deploy` job needs its `migrate` job, so migrations always complete before code deployment.

**Who writes the Production deployment records.** The deploy workflow itself
does — not the Vercel GitHub integration. Vercel reports a build cancelled by
the Ignored Build Step only as a commit status (`Vercel — Canceled by Ignored
Build Step`) and creates no deployment record, and `vercel deploy --prod` is a
CLI deploy the integration never reports at all. So do not expect Vercel's
badges on the Environments → Production page the way you see them on Preview
and staging. Instead, `deploy-production.yml` holds `deployments: write`
and posts the record itself: `in_progress` before the deploy, then `success`
(with `environment_url` `https://wobblepot.com`) or `failure` after it. The run
summary links to the record it wrote.

After the `success` status, the same run **retires the previous release's
record** — it marks every other `ACTIVE` Production deployment `inactive`, so
the page lists exactly one active release at a time (HON-611). That sweep is
explicit because the `auto_inactive` flag on the status is observably a no-op
here; without it, 14 records claiming to be active had piled up by
September 2026. `FAILURE` records are left alone — they are honest history of
a failed deploy, not stale actives.

That makes the workflow the only writer **on the release path** — but not the
only way production changes. A Vercel-side promote (the rollback below) moves
production without writing any GitHub record, so the card keeps asserting
whatever the last workflow run said. Correct the record by hand when you roll
back that way; the procedure below says how.

A failed record write never goes green. The step that creates the record does
carry `continue-on-error`, so that a deployments-API failure cannot cancel a
release whose migrations are already applied, and the job's final step turns
that failure back into a red run; the status steps carry none. A run whose **deploy**
step is green but whose **record** step is red means the release shipped and the
record did not — the drift is meant to be visible rather than swallowed. Left
unwritten, that page goes stale silently: between June and September 2026 its
Active deployment was a failed June build, while production was healthy and many
releases newer (HON-602).

### Vercel Configuration

**Ignored Build Step** is configured with:

```bash
if [ "$VERCEL_ENV" = "production" ] || [ "$VERCEL_GIT_COMMIT_REF" != "main" ]; then exit 0; else exit 1; fi
```

**Vercel Ignored Build Step logic:**

- `exit 0` → "Yes, ignore this build" → Vercel **skips** the build
- `exit 1` → "No, don't ignore this build" → Vercel **proceeds** with build

The command answers "Should I ignore this build?" (not standard shell success/failure logic).

This allows:

- ✅ Staging environment - Auto-deploy from main
- ❌ Preview deployments (PR branches) - No build
- ❌ Production environment - Manual deploy only

**Why PR branches get no preview.** Build CPU minutes were about 70% of the
Vercel bill (October 2026: $37 of $50), and PR previews were about 70% of those
minutes: every push built one, and the Neon integration redeployed each branch's
first push. Nothing used them. Screens are driven on `pnpm review:local`,
and the label-gated preview-smoke workflow ran on 0 of 432 PRs that month, so
it was removed. To get a preview for one branch, run `vercel deploy` from it.

**PR branches create no deployment at all.** `vercel.json` sets
`git.deploymentEnabled` to `{ "**": false, "main": true }` (`**`, not `*`,
because branch names contain `/`). The Ignored Build Step alone was not enough:
Vercel still created a deployment for each push and only cancelled its build,
and the Vercel–Neon integration acts on that deployment. It created a
`preview/<git-branch>` Neon branch for every PR, and cancelled and redeployed the
first push, which left a `Canceled from the Vercel Dashboard` failure status
(HON-1348). With no deployment, a PR gets no Vercel status, no preview branch and
no redeploy. A `vercel deploy` from a branch still creates a deployment, so it
still gets a `preview/<git-branch>`; the daily Neon sweep reaps it once the git
branch is gone. The Ignored Build Step stays, because it also keeps production
builds manual.

### Email deliverability

Resend + Cloudflare DNS setup, FROM-address conventions, DMARC reading, and
the escalation path (`p=none` → `quarantine` → `reject`, tracked in HON-480)
live in [EMAIL_SETUP.md](./EMAIL_SETUP.md). Confirm `RESEND_API_KEY` is set
in Vercel **production** before promoting any change that touches an email
send-site.

### Rollback Procedure

If production deployment fails:

1. **Code rollback**:
   - Vercel Dashboard → Deployments
   - Find previous working deployment
   - Click "⋯" menu → "Promote to Production"

2. **Correct the GitHub deployment record** — a dashboard promote writes none, so
   Environments → Production would go on showing the rolled-back commit as green
   and Active, which is the same lie the June 2026 badge told (HON-602). Mark the
   bad record inactive, taking `<id>` from the deploy run's summary or from
   `gh api 'repos/kaupok/wobblepot/deployments?environment=Production&per_page=1'`:

   ```bash
   gh api "repos/kaupok/wobblepot/deployments/<id>/statuses" -f state=inactive
   ```

   Then, once a commit with the fix has a green staging-smoke run, run **Deploy production** again so a
   fresh accurate record is written. Do not stop after the `inactive` — it is not
   sufficient on its own. Don't guess at what the page shows in the meantime
   either: through the June–September 2026 window described above it tracked the
   _newest_ record, surfacing that `failure` while fourteen older deployments sat
   `ACTIVE` behind it. Writing a fresh record is the only reliable way to make
   the page state something true.

   The re-run also retires whatever is still `ACTIVE`, including the bad record
   (HON-611), so there is nothing older to chase afterwards. Still post the
   `inactive` above straight away: it is what stops the page asserting the
   rolled-back commit is live during the window between the promote and the
   re-run.

3. **Database rollback**: see [RUNBOOKS/database-recovery.md](RUNBOOKS/database-recovery.md) for migration rollback and PITR procedures.

**Prevention**: Always test thoroughly in staging before production deployment.

### Security incidents and data breaches

A failed deploy that **exposes or corrupts personal data** is not just a rollback — it is a potential GDPR personal-data breach with a statutory 72-hour clock. If a deploy leaks a credential, exposes an unauthenticated endpoint, or corrupts user data, follow [RUNBOOKS/breach-notification.md](RUNBOOKS/breach-notification.md) (GDPR Art. 33/34) **in parallel** with the rollback above. The breach clock starts on awareness — do not wait for the rollback to finish before starting the breach process.

### Scheduled jobs (cron)

`vercel.json` defines two daily Vercel Crons. Vercel allows 100 crons per project on every plan; on Hobby each runs at most once a day and fires within the hour it names.

The weekly planning reminder runs at 16:00 UTC: `/api/cron/weekly-reminders` (HON-1084) emails each member who switched the reminder on, on their chosen weekday in the household timezone, when next week has no meals planned. It returns `{ sent, skipped, failed }`. It shares `CRON_SECRET` and the same 500/401 behaviour with the purge; without the secret in production the reminders never go out. See [EMAIL_SETUP.md](EMAIL_SETUP.md) → Weekly planning reminder.

The purge runs at 03:00 UTC: `/api/cron/purge-deleted-users` — the GDPR Art. 17 hard-purge of accounts whose 30-day grace window has elapsed. It is authenticated by `CRON_SECRET`, which **must be set on Production** (Vercel auto-injects the `Authorization: Bearer` header on scheduled runs). If `CRON_SECRET` is unset in production the route returns 500 and the purge never runs, breaking the published 30-day retention promise. See [RUNBOOKS/gdpr-deletion.md](RUNBOOKS/gdpr-deletion.md) for the full deletion/recovery flow and the per-model cascade, and [ENVIRONMENT_SETUP.md](ENVIRONMENT_SETUP.md) § "Cron secret" for provisioning.

### Global meal illustrations

Global meals (`householdId` null — the seed catalogue every household sees) never get an image from the lazy route `POST /api/meals/[id]/image`: one household's AI cap must not pay for a shared asset (HON-735). An operator draws them once with `scripts/generate-global-meal-images.ts` (HON-738).

**When to run it:** after new global seed meals land, after a global meal's name, description, ingredients or preparation notes change (the edit clears its image), and after a bump of `MEAL_IMAGE_PROMPT_VERSION` in `src/lib/meal-images/prompt.ts`, which makes every existing image stale. It selects global meals whose `imageStatus` is not `ready`, or whose `imagePromptVersion` is not the current one, so a rerun only picks up what is missing.

**Cost:** about $0.06 per image ($0.042 for the drawing and $0.018 for the three vessel samples that set its footprint, see [Meal footprint backfill](#meal-footprint-backfill)), plus about $0.008 per image with `--judge`, so ~$16.50 for the full ~273-meal catalogue. It is printed at the end and never ledgered: no household owns it, so there are no `AiUsage` rows.

**1. Dry run (free).** Prints the number of meals and the estimated cost. It only reads the database.

```bash
pnpm meal-images:global                       # all meals that need an image
pnpm meal-images:global --meal="Irish Lamb Stew"   # one meal, by id or English name
pnpm meal-images:global --type=breakfast           # only meals suitable for one slot
```

**2. Generate (costs money, needs `OPENAI_API_KEY`).** Draws into `.temp/global-meal-images/<timestamp>/`: one image per meal (`<slug>.png`; the publish stores it as a JPEG, see [Meal image re-encode](#meal-image-re-encode)), a `manifest.json` and a contact sheet, `index.html`. It writes nothing to the database or to Blob, so it is safe against any `DATABASE_URL` — which is only read to select the meals. Start with a small slice.

```bash
pnpm meal-images:global --confirm --limit=3
pnpm meal-images:global --confirm [--judge]
```

**Rate limit — plan on about an hour for the full catalogue.** The OpenAI organisation's tier allows **5 images per minute** for `gpt-image-2.5-flare`, so ~273 meals take at least ~55 minutes however the run is split; at one image in flight (~18 s each) expect nearer 80. `--concurrency` therefore defaults to 1: the first real run, at `--concurrency=4`, lost 4 of 16 images to 429s (HON-742). A rate-limited image is retried after the delay OpenAI names, or 15 s, 30 s and 60 s, before its meal is marked failed; a failed meal is simply selected again by the next `--confirm`. The run ends by printing its effective rate in images per minute — at or near 5, the tier is the bottleneck and more lanes would only add waiting. `pnpm meal-images:global --help` lists every flag.

`--judge` adds the `REVIEW_MODEL` vision check in report-only mode: its findings show on each contact-sheet cell but never trigger a regeneration. Here the operator is the gate, so it is optional.

**3. Review.** Open `index.html` and note the slug of every image to reject. The images are drawn from the English name and description and shared by every locale. Each file is already fitted: `generateMealImage` classifies the vessel and scales every vessel to its size, a 27 cm plate at 0.58 of the frame width, before the batch writes it (HON-1024), so the sheet shows what will be published. The manifest records the `vessel` and the `fit` per image.

**4. Publish to staging, then to production.** Point the environment at the target — its `DATABASE_URL`, plus Blob credentials for the **same** environment, since staging and production use different Blob stores (see [ENVIRONMENT_SETUP.md § Vercel Blob](ENVIRONMENT_SETUP.md#vercel-blob-meal-images)). The script checks the credentials before uploading and prints these steps when they are missing or expired.

- **Staging** authenticates with `BLOB_STORE_ID` plus `VERCEL_OIDC_TOKEN`. The token expires after about a day; `vercel env pull --environment=<env> /tmp/<file>` gives you a fresh one (never a bare `vercel env pull`, which writes `.env.local`).
- **Production refuses a pulled OIDC token.** A token from `vercel env pull` carries the claim `environment: development`, whatever `--environment` names, and the production store is connected to Production only, so every upload fails with `OIDC is enabled for this project, but not for the "development" environment` (HON-1050). Use the store's static read-write token instead:
  1. In the Vercel dashboard, open the production Blob store (`wobblepot-images-prod`) → Projects → **Configure honkadori**. Tick **Add a read-write token env var to this connection**, with **Sensitive off**. Vercel writes `BLOB_READ_WRITE_TOKEN` into Production. A sensitive variable can never be read back, so with Sensitive on the pull below returns an empty value. The deployed app is unaffected, because `@vercel/blob` prefers OIDC when both are set. Do this once.
  2. Export the token in the shell, and blank both the OIDC token and the store id. The scripts load `.env` through `dotenv/config`, which fills in any variable that is not already set, so `unset VERCEL_OIDC_TOKEN` brings the stale `.env` token back and the script reports it as expired. An empty value counts as absent. The store id must be blank too: with no OIDC token, `@vercel/blob` tries to refresh one from the linked Vercel project, and if that works, a set `BLOB_STORE_ID` wins over the read-write token and the upload goes to the staging store from `.env`. The script refuses that combination. The read-write token carries its own store id:

```bash
vercel env pull --environment=production /tmp/wobblepot-prod.env
export BLOB_READ_WRITE_TOKEN="$(grep '^BLOB_READ_WRITE_TOKEN=' /tmp/wobblepot-prod.env | cut -d= -f2- | tr -d '"')"
export VERCEL_OIDC_TOKEN=   # empty, not unset: dotenv would refill it from .env
export BLOB_STORE_ID=       # empty too, so a refreshed OIDC token cannot pick the staging store
rm /tmp/wobblepot-prod.env
```

On this path the script names `BLOB_READ_WRITE_TOKEN` as its Blob source before it asks for the host. Then publish:

```bash
pnpm meal-images:global --publish=.temp/global-meal-images/<timestamp> --exclude=slug-one,slug-two
```

It prints what it will skip and why, then the database host and Blob store, and publishes only after you type the host back exactly (`--yes=<host>` does the same non-interactively). For each image it uploads through `putMealImage` and sets `imageUrl`, `imageStatus = ready` and `imagePromptVersion`, and it deletes the blob of an older-version image it replaces.

Because generation does not depend on the environment, publish the **same run directory** to staging, check it on `wobblepot.dev`, then publish it to production. Meals are matched by the slug of their English name (ids differ between databases). A meal is skipped if it is already `ready` at the current version, so publishing twice is a no-op. It is also skipped if its prompt no longer matches the one drawn, meaning the meal changed since: regenerate it. Publish uses the route's claim columns (`imageClaimedAt`), so two concurrent publishes cannot both attach an image, and an edit mid-upload discards the upload.

**5. Rejected meals.** An excluded meal stays without an image and is selected again by the next `--confirm` run. Repeat steps 2–4 for just those, with `--meal=` or a fresh full run.

### Meal hue backfill

A meal's card tint comes from `Meal.imageHue`, which is extracted from its image once, when the image is stored ([DESIGN.md → Imagery](DESIGN.md#imagery)). When the rule in `src/lib/meal-images/colour.ts` changes (HON-1009 made it pick the most distinctive colour against `HUE_BASELINE`; HON-1014 let a colour split across a bin edge qualify), stored meals keep their old hue until `scripts/backfill-meal-hues.ts` re-extracts it. It fetches each stored image and regenerates nothing, so it costs no AI spend. It reads every meal with `imageStatus = ready` and an `imageUrl`; a household's copy of a global meal shares that meal's image, so each distinct image is fetched once. An image that cannot be fetched is logged and its meals are skipped.

**When to run it:** after a change to the hue rule or to `HUE_BASELINE`, on staging and then production. Meals drawn after the change already get the new rule.

**1. Dry run (writes nothing).** Writes a contact sheet to `.temp/meal-hues/<timestamp>/index.html` (each meal's image on a card in its old tint and its new tint, with both hues) and prints a 20° histogram of the old and new hues.

```bash
pnpm meal-images:rehue
```

**2. Review.** Open the sheet. A tint should come from the food: a green dish green, a tomato dish red, a brown stew still orange.

**3. Write, on staging and then production.** Point `DATABASE_URL` at the target and confirm. It asks for the database host to be typed back (`--yes=<host>` does the same non-interactively) and then writes `imageHue` for each meal whose hue changed. Nothing else changes: `updatedAt` is pinned, as in the image route, and a meal whose image or content changed since it was read is skipped and picked up by a rerun.

```bash
pnpm meal-images:rehue --confirm
```

**Regenerating `HUE_BASELINE`.** `pnpm meal-images:rehue --baseline` prints the mean hue-bin shares over the distinct stored images as a ready-to-paste `HUE_BASELINE`, and writes nothing. The constant is checked in, so a new one lands in a PR (update the date and source in its comment) before the backfill runs. Regenerate it when the image style changes, such as a `MEAL_IMAGE_PROMPT_VERSION` bump or HON-971. The 2026-10-03 constant came from the 25 distinct images in a fork of staging; one taken from the full production catalogue is more representative.

**The landing page is not in the database.** `src/components/landing/ShowcaseMealCard.tsx` hardcodes the hues of the three example-day illustrations in `public/landing/`, and `src/components/landing/LandingFeatures.tsx` the butter chicken's, so the backfill does not reach them. After a rule or baseline change, re-extract them with `extractHue` and update the four values in the same PR.

`pnpm meal-images:rehue --help` lists every flag.

### Meal footprint backfill

Every vessel in a meal illustration is drawn to one scale: a 27 cm dinner plate is 0.58 of the frame width and a smaller vessel narrower by its diameter, with the drawing centred top to bottom ([DESIGN.md → Imagery](DESIGN.md#imagery)). `generateMealImage` fits each image it keeps: a `REVIEW_MODEL` vision call names the vessel and estimates its diameter from the food on it, and `src/lib/meal-images/footprint.ts` scales the drawing about the rim and pads it with white (HON-1024). Images stored before that, or before a change to `FOOTPRINT_SCALE`, keep the width they were drawn at until `scripts/refit-meal-images.ts` refits them from the stored file. Nothing is regenerated. It reads every meal with `imageStatus = ready` and an `imageUrl`, fetches each distinct image once (a household's copy of a global meal shares its image), and leaves an image it cannot read or classify as it is. The fit reads the vessel and diameter stored on the meal (`imageVessel`, `imageDiameterCm`), which the image route and the global publish write when they store an image (HON-1034). Only an image without a stored estimate is classified, the only AI spend at about $0.018 per image (it needs `ANTHROPIC_API_KEY`), and `--confirm` stores that estimate, also on an image that does not move. So a refit moves each image by the rule change alone, and a rerun asks the model nothing. The summary's last line counts the images that used a stored estimate and those classified in the run. The first refit after HON-1034 classifies every image stored before it, and those estimates carry the sampling churn below once. The model is shown every image with its rim at one width, so the answer does not depend on what the last fit did, and it is asked three times and settled on the median, because one answer moved by 2 cm between runs on a fifth of the images. Between two reruns on 51 images the median moved on 6, four of them by 1 cm, which is inside the fit's tolerance; a 2 cm move refits the image by a few percent.

**When to run it:** after a change to the scale or to the measurement, on staging and then production. Meals drawn after the change are already fitted. Running it twice is a no-op: a fitted image measures at its target and is kept. A change to `VESSEL_PROMPT` in `src/lib/meal-images/vessel.ts` is not picked up from stored estimates: the refit classifies only an image whose meals have none.

**1. Dry run (writes nothing).** Writes the fitted files and a contact sheet to `.temp/meal-footprints/<timestamp>/index.html`: each image as drawn and as fitted, under dashed guides at the width its size calls for and the frame's centre line, with the vessel and its diameter on each card, plus a per-vessel summary of the sizes, how many images move and the range of camera elevations the plates were drawn at.

```bash
pnpm meal-images:refit
```

**2. Review.** Open the sheet. Every vessel fills its guides with the drawing centred on the horizontal line, and a side plate's guides are narrower than a dinner plate's. Check the diameter on a card that looks wrong for its food: a bagel sits on a 20 to 24 cm plate, a shakshuka on 26 to 27. The camera elevation on each plate's card is reported, not corrected: a plate far from the others (most sit between 35° and 44°) can only be redrawn.

**3. Write, on staging and then production.** Point the environment at the target: its `DATABASE_URL`, plus Blob credentials for the **same** environment, exactly as for a publish (above). It checks the Blob credentials, asks for the database host to be typed back (`--yes=<host>` does the same non-interactively), then for each rescaled image uploads the fitted file through `putMealImage` to a new URL, moves `imageUrl` for every meal on the old URL with `updatedAt` pinned, and deletes the old blob once every meal on it has moved. An estimate classified in the run is written in the same update, or on its own, under the same pins, for an image that stays. `imageHue` does not change: the hue rule drops white and grey pixels, so scale does not affect it. A meal whose image or content changed since it was read is skipped and picked up by a rerun.

```bash
pnpm meal-images:refit --confirm
```

**The landing page is not in the database.** The three illustrations in `public/landing/` were fitted by hand in HON-1024 (`fitFootprint`, then JPEG at quality 92) and moved to the box-centre anchor in HON-1031 (`fitFootprint` with the diameter whose target is the rim's current width, so the scale is 1). After a target or anchor change, refit them the same way in the PR, and re-extract their hues for `ShowcaseMealCard.tsx`: a move changes what the centre crop sees.

`pnpm meal-images:refit --help` lists every flag.

### Meal image re-encode

`putMealImage` stores every meal image as a JPEG at quality 85, 1536 × 1024, flattened on white (`src/lib/meal-images/encode.ts`, HON-1661). The model draws a PNG of about 1.5 MB; the JPEG is 42 to 125 KB, median 89 KB. Images stored before that are PNGs, and they filled the two Blob stores to 880 MB of the Hobby plan's 1 GB. `scripts/reencode-meal-images.ts` re-encodes them from the stored file. Nothing is regenerated, and `imageHue` and the vessel estimate do not change. It reads every meal with `imageStatus = ready` and an `imageUrl` that is not a `.jpg`, and fetches each distinct image once. Running it twice is a no-op.

Not WebP: the Pinterest pin (`src/app/meal-plans/[slug]/pin.png/route.tsx`) draws the stored files through `next/og`, and satori renders a WebP as blank.

**1. Dry run (writes nothing).** Prints each image's size before and after, and the total it frees.

```bash
pnpm meal-images:reencode
```

**2. Write, on staging and then production.** Point the environment at the target: its `DATABASE_URL`, plus Blob credentials for the **same** environment, exactly as for a publish (above). It checks the Blob credentials and asks for the database host to be typed back (`--yes=<host>` does the same non-interactively). Then, for each image, it uploads the JPEG through `putMealImage` and moves `imageUrl` for every meal on the old URL, pinned on `imageStatus = ready` and `updatedAt`. It deletes the old blob once every meal on it has moved. A meal redrawn, claimed or edited since it was read is skipped and picked up by a rerun.

```bash
pnpm meal-images:reencode --confirm
```

**3. Purge the caches at once.** Two cached reads keep the old URLs after the run, and those blobs are now deleted: `loadSampleWeek` (24 hours) and the landing demo day (1 hour), both `unstable_cache`. Until they refresh, the sample-week pages, the landing demo and `pin.png` show no meal images. A purge deletes no data; pages and reads rebuild on the next request. It covers every environment of the project, so after a staging run it empties the production caches too. The CLI asks a person to approve it:

```bash
vercel cache purge --scope honkadori --project honkadori
```

**4. Check.** Open a sample week page (`/meal-plans/<slug>`) and its `pin.png`: the image URLs end in `.jpg`, and the pin shows the meal images. Then `vercel blob list-stores --scope honkadori` shows the store's new size. The first run, on 2026-12-19, took each store from about 440 MB to 24 MB (HON-1662).

`pnpm meal-images:reencode --help` lists every flag.

### Library preparation steps

The signed-out home page shows three library meals a day and opens each in the cook view, steps included (`src/lib/landing/load-demo-day.ts`, `LandingDeck`). A public page must never call the AI, so an operator writes the steps ahead of time with `scripts/generate-library-steps.ts` into `MealPreparationSteps`: one row per meal and locale, for the meal's own `servings`. The recipe cook view stores rows at other serving counts in the same table (HON-1379); the script and the page read only the row at the meal's own `servings`. The page picks only from library meals that have a ready illustration and a fresh row; when it cannot fill breakfast, lunch and dinner it falls back to a static example day, so the script is never a blocker, only the switch that turns the demo on.

**It runs on every deploy.** Both migration workflows (`deploy-db-migrations-staging.yml`, `deploy-db-migrations-production.yml`) run `pnpm steps:library --confirm --limit=30` after the seed, with `continue-on-error` and an 8-minute step timeout, so a provider outage never blocks a deploy and a partial run only leaves some meals out of the demo until the next one. The step uses the `ANTHROPIC_API_KEY_CI` repository secret, the same key `ci.yml` runs the AI tests with (the older `ANTHROPIC_API_KEY` secret is stale and rejected). A rerun writes only what is missing or stale: a meal that got an illustration since, or one whose name, servings, time, ingredients or translation changed (the row's `inputHash` no longer matches `stepsInputHash` of the prompt inputs), or a new locale. The seed does not stale anything: it updates a meal only when the seed data changed it, and the hash reads the meal's content, not its `updatedAt`. Most deploys write nothing. The rows are per database, so staging and production fill independently. Run it by hand only to fill a database ahead of a deploy, or past the per-run cap.

**Cost:** about $0.02 per meal and locale on Sonnet, so ~$0.70 for the 16-meal pool in both locales. Printed at the end and never ledgered: no household owns it.

```bash
pnpm steps:library                           # dry run: what would be written, and the estimate
pnpm steps:library --confirm                 # write every missing or stale row (needs ANTHROPIC_API_KEY)
pnpm steps:library --locale=et --limit=5     # one locale, first five
pnpm steps:library --meal="Beef Bibimbap" --confirm
```
