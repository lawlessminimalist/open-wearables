# FORK.md — how this fork diverges from upstream

Fork of [the-momentum/open-wearables](https://github.com/the-momentum/open-wearables),
self-hosted on a single-node k3s cluster.

`AGENTS.md`, `backend/AGENTS.md` and `frontend/AGENTS.md` are **upstream's** and
describe the project generally. **This file is the fork-specific layer**: how our
divergence is structured, and the failure modes it has actually produced. Most of
what follows was learned by breaking something.

---

## 1. The ow-patches system

We deliberately avoid editing upstream source. Instead, `ow-patches/local/<id>.py`
files monkey-patch upstream symbols at import time. `backend/app/__init__.py`
calls `_apply_ow_patches()` once at process startup, which loads
`ow-patches/apply.py` and installs whatever is enabled.

Why: a `git merge upstream/main` then never conflicts on those files, so
reconciles stay cheap.

**`ow-patches/PATCHES.md` is the registry and the source of truth.** Every patch
has an entry with `what_we_changed`, `retire_when` and a `replacement_kind`.

### Three ways a patch reaches the running app

`PATCHES_ENABLED` in `apply.py` is **only a flag dict — it does not install
anything.** Installation is driven by three separate mechanisms:

| Mechanism | Where | Notes |
|---|---|---|
| `_STANDALONE_PATCHES` | tuple in `apply.py` | `apply_patches()` iterates this and calls each module's `install()` |
| `_COMPOSED_PATCHES` | tuple in `apply.py` | wired by `_compose_sleep_summaries` / `_compose_activity_summaries`; note a composer must call `install()` explicitly if the patch also replaces a symbol |
| inline in a composer | code in `apply.py` | the composer implements the behaviour directly; the patch file is documentation only (currently only `fix-summary-timezone-echo`) |

**Adding a flag without wiring it produces a patch that reports as enabled
everywhere and never runs.** That has happened twice — see section 3.

Current state (2026-10-19): 15 backend patches registered, 10 enabled, 5 retired, 6 standalone, 3 composed, 1 inline (plus 4 active `structural` entries: celery-late-acks, ci-publish-images-upstream-only, historical-sync-chunking, garmin-connect-default-priority; celery-worker-signal-forwarding and frontend-display-timezone are retired).

### `replacement_kind` and why it matters

- `wholesale-replace` — reimplements an upstream method body. **These shadow
  upstream.** A merge will not conflict (we never touch the upstream file), so if
  upstream rewrites that method our copy silently wins and drops their changes.
  This is the single most dangerous category.
- `decorate` — wraps upstream and post-processes. Inherits upstream changes.
- `structural` — a real source edit (schema field, DB column, frontend). Conflicts
  normally at merge time.
- `standalone` — a self-contained function swap with no upstream body to go stale.

---

## 2. Hard rules

**Never patch a file the fork owns.** Patches exist to avoid upstream conflicts.
Applying one to fork-owned source buys every shadowing hazard and none of the
benefit. `fix-calories-total-mislabelled` monkey-patched
`GarminConnect247Data.save_daily_stats_for_date` — a fork-only file — and silently
shadowed later edits to that same method. New fields simply never ran, with no
error and no failing test. It happened a second time:
`fix-garmin-connect-rate-limit-backoff` replaced `load_and_save_all` in the same
file and hid the VO2max sync added on 2026-08-29 until the 2026-09-13 reconcile
audit noticed (retired into source that day). Fork-owned code is edited directly.

**`garmin_connect/` is fork-only.** It does not exist upstream. Edit it directly;
it will never conflict.

**The image must contain `ow-patches/`.** See section 4 — this is not optional and has
bitten production.

**Assume a `wholesale-replace` patch is stale until you have diffed it.**
"Installs without raising" is a very weak signal.

**Prefer range-capable provider endpoints over per-day loops.** Request volume is
the binding constraint on `garmin_connect` — a per-day endpoint multiplies by the
size of the sync window. This is not theoretical: an hourly sync with a per-day
loop got the Garmin account IP rate-limited and then **locked**.

---

## 3. Failure modes this system has actually produced

Each of these was silent. None raised, none failed a test at the time.

1. **The whole patch directory missing from the image** → every patch inert, app
   boots clean. `_apply_ow_patches()` returned early when it could not find the
   directory. Now guarded by `OW_PATCHES_REQUIRED`.
2. **A flag with no wiring** → `fix-garmin-connect-rate-limit-backoff` shipped
   inert because its id was added to `PATCHES_ENABLED` but not
   `_STANDALONE_PATCHES`. Its own tests passed because the fixture called
   `install()` directly.
3. **A composer loading a module without installing it** →
   `fix-sleep-stages-missing`'s Ultrahuman half was inert while PATCHES.md
   asserted it was live.
4. **A wholesale-replace patch falling behind upstream** → upstream added
   `DataSource.device_type` to two aggregate queries; both UTC-bucketing patches
   shadowed it away, so the API returned `device_type: null` forever. Every
   consumer reads it with `.get()`, so nothing failed.
5. **A test loading its own copy of a patch** → the rate-limit test registered the
   patch under a different module name and installed it over the real one, both
   polluting other tests and hiding (2).
6. **A rebase dropping a fork-only keyword argument** → reconciling
   `fix-spo2-respiratory-missing` onto upstream's rewritten `load_and_save_all`
   copied upstream's body faithfully and lost `source=` from the `vo2_max` and
   `active_time` constructors. Since a `data_source` row is keyed on
   `(user_id, device_model, source)`, those two series began writing to a second,
   NULL-source row — the provider's history split in half, with no error. The
   same shape from the other direction: `garmin_connect` set `device_model=` on
   its `EventRecordCreate` but on none of its eight `TimeSeriesSampleCreate`
   calls, so one watch resolved to two identities. **A faithful copy of
   upstream's body is not automatically a correct patch** — the fork's added
   arguments have to be re-applied deliberately, which is what Phase 4 of the
   reconcile skill is for.

### The five guard tests

Keep them green; they exist because of the list above.

| Test | Catches |
|---|---|
| `backend/tests/test_ow_patches_guard.py` | the directory missing from the image (`OW_PATCHES_REQUIRED`) |
| `backend/tests/test_ow_patches_installed.py` | a patch that is enabled but not actually installed — asserts every patched symbol's `__module__` is an `_ow_patches*` module, and that the flag dict and the wiring tuples agree |
| `backend/tests/test_ow_patches_column_drift.py` | a wholesale-replace patch that has dropped an ORM column upstream added |
| `backend/tests/test_ow_patches_identity_drift.py` | a patch or fork-owned provider that omits `source=` / is inconsistent about `device_model=` on a persisted-row constructor, splitting one device across two `data_source` identities |
| `backend/tests/test_ow_patches_shadow_drift.py` | an upstream method a wholesale-replace patch shadows has changed since the patch was last verified (hash recorded by `check_upstream.py --update-baseline`) |

---

## 4. Deployment

**`ow-patches/` lives at the repo root, outside the `./backend` build context**,
so upstream's `backend/Dockerfile` cannot `COPY` it. Without help, the image ships
without patches, `_apply_ow_patches()` finds nothing, and **every patch silently
no-ops** — while the structural halves (DB columns, schema fields, frontend edits)
are still present, producing "the field exists but is always null".

Three guards, keep all three:

1. **`Dockerfile.ow-patches`** (repo root) — fork-owned overlay layering
   `ow-patches` onto the upstream-built image and setting `OW_PATCHES_DIR` +
   `OW_PATCHES_REQUIRED=1`. CI and `scripts/build-push.sh` both build through it
   and then assert `apply.py` is present in the result.
2. **`OW_PATCHES_REQUIRED=1`** — turns a missing directory into a hard startup
   failure naming every path searched, instead of a silent skip.
3. **Deployment manifests must run the overlay image.** A plain
   `podman build ./backend` ships an unpatched image again.

Check a running cluster:

```bash
kubectl -n open-wearables exec deploy/app -- ls /root_project/ow-patches/apply.py
```

**Publishing** is `.github/workflows/publish-ghcr.yml` (fork-owned; upstream's
`publish-images.yml` targets Docker Hub credentials we do not have). The backend
builds in two steps — upstream image, then the overlay — and pushes to
`ghcr.io/<owner>/open-wearables-{platform,frontend}`. `scripts/build-push.sh` does
the same locally for fast iteration.

`VITE_API_URL` is **not** baked into the frontend image. Since upstream 0.10.0
the frontend is a SvelteKit server (adapter-node on bun) that reads it from the
container env at runtime (`$env/dynamic/public`, `frontend/src/lib/server/api.ts`),
so one image serves any environment. The deployment must set it (the address a
browser or phone dials); `API_URL` optionally overrides the server's own hop to
the backend (e.g. the in-cluster service). Without either the server falls back
to `http://localhost:8000`.

---

## 5. Reconciling with upstream

**Nothing from this checkout may reach upstream's tracker.** `gh pr create` on a
fork defaults its base repo to the PARENT, and on 2026-09-13 that opened a
fork-internal reconcile PR upstream (their #1611). Three layers now prevent it:

1. `.claude/settings.json` sets `GH_REPO=<fork>` for every command Claude runs, so
   gh's default target is the fork even when `--repo` is omitted.
2. Per clone: `git remote set-url --push upstream no_push` (do this after cloning).
3. A PreToolUse hook (`.claude/hooks/block_upstream_pr.py`, via the
   `block-upstream-pr.sh` wrapper, wired in `.claude/settings.json`) that parses each
   Bash command quote-aware, drops heredoc bodies, unwraps `env`/`sudo`/`bash -c`,
   and denies: any `gh` command naming the upstream slug; any `git push` to the
   upstream remote or URL; any mutating `gh` command (pr/issue/release write verbs,
   destructive `gh repo` verbs, mutating `gh api`) without an explicit fork target.
   It fails closed if python3 is missing. Known false positive: a PR body citing
   upstream by full slug — use `--body-file`.

**No AI attribution in commits or PR text** (convention since 2026-10-19; the harness
added trailers to the 2026-10-31 reconcile anyway). Four layers, one pattern
(`ATTRIBUTION_RE` in `block_upstream_pr.py`):

1. `.claude/settings.json` `attribution` keys switch the harness's trailer and PR line off.
2. Rule 4 of the Bash guard denies a commit, tag or `gh` write whose own text, heredoc or
   `-F`/`--body-file` file carries attribution. It guesses from shell text.
3. Per clone: `git config core.hooksPath .githooks`, which enables `.githooks/commit-msg`,
   the check on the real message (covers `$(cat f)`, `--amend --no-edit`, the editor and
   commits made outside Claude Code).
4. `.github/workflows/no-ai-attribution.yml` fails a PR whose fork commits (those not on
   upstream/main) or description carry it, and re-runs on description edits.

Use the **`upstream-reconcile` skill** (`.claude/skills/upstream-reconcile/`).
It encodes the full procedure, including the shadow audit that `check_upstream.py`
cannot do on its own.

Quick orientation:

```bash
git fetch upstream
python ow-patches/check_upstream.py          # drift report
python ow-patches/check_upstream.py --update-baseline   # ONLY after re-verifying
```

`ow-patches/.upstream-baseline` records the last fully-reconciled upstream commit.

> The baseline is refreshed only at the END of a reconcile, after every flagged
> `wholesale-replace` patch has been body-diffed. A refreshed baseline on
> unverified patches hides the drift from the next reconcile.

### `check_upstream.py` blind spots

It reports *which files upstream touched*, not whether our copy still matches. Two
specific gaps to compensate for manually:

- **Semantic drift.** It flagged the file that had lost `device_type`, but could
  not see the missing column. A human or an agent must diff the bodies.
- **`structural` patches, including everything frontend.** It reported
  `frontend-display-timezone` as "no drift / keep" while that patch owned most of
  the conflicts in the 2026-08 merge. A green row there means "not tracked", not
  "safe".

Two gaps it used to have are closed (2026-12-06). It now reads each patch file's
module-level `app.*` imports and reports `BROKEN IMPORT` when upstream no longer has
the name, because a patch module is imported while the app imports and one renamed
helper takes the backend down with the replaced method's hash unchanged. And the
method hash no longer depends on the Python that computes it: `ast.dump` output
differs between interpreters, which flagged every hashed symbol as changed when the
system `python3` was newer than the backend's.

---

## 6. Fork-only additions worth knowing

| Thing | Where |
|---|---|
| `garmin_connect` provider (Garmin Personal API, per-user keys) | `backend/app/services/providers/garmin_connect/` |
| Patch system | `ow-patches/` |
| Image overlay | `Dockerfile.ow-patches` |
| GHCR publishing | `.github/workflows/publish-ghcr.yml` |
| Local build/deploy | `scripts/build-push.sh`, `make push_local_k3s` |
| Reconcile skill + audit prompt template | `.claude/skills/upstream-reconcile/` |
| Upstream guard hook, its case table, and the agent telemetry hook | `.claude/hooks/` |
| Symbol-level drift, registry lint, recorded method hashes | `ow-patches/check_upstream.py`, `ow-patches/symbol_hash.py`, `ow-patches/.upstream-symbols.json` |
| Fork-owned CI for the above | `.github/workflows/ow-patches.yml` |
| Harness traps, open work, what moved | `.claude/HARNESS-NOTES.md`, `TODO.md`, `CHANGELOG.md` |
| Longevity tracking context | `k8s/manifests/open-wearables/LONGEVITY.md` in the homelab repo (moved out of the public fork 2026-09-13) |

The deployment's `LONGEVITY.md` (homelab repo, `k8s/manifests/open-wearables/`) records which of this platform's signals carry
outcome evidence, which are vendor decoration, and the device-vs-population
calibration offsets that otherwise corrupt any benchmarking. Read it before
adding a health metric to a dashboard or setting a target on one — several
prominent wearable numbers (Body Battery, readiness scores, fitness age, SpO2,
deep-sleep minutes) have no validation behind them at all.

### `garmin_connect` and the Personal API

Since 2026-11-01 `garmin_connect` uses Garmin's Personal API instead of scraping a
login. Each user's own key is stored Fernet-encrypted with `MASTER_KEY` on their
`UserConnection` (`credentials.py`), exchanged for a 24-hour bearer per sync, and bound
for that user's run through a context variable (`client.bound`), so one strategy serves
every user. The key is linked from the pairing page through a route authorized the way
upstream's OAuth authorize is: an API key, a developer token, or the connect token the
pairing link carries, scoped to that user (since the 2026-12-06 reconcile; before it both
were public). Garmin publishes no limits and sends no
Retry-After, so requests are paced to one per second per key, a 429 backs off
exponentially (30, 60, 120, 240s), and only then records a per-user Redis cooldown
(1h doubling to 24h) that makes the rest of the sync fail fast; a historical window
skipped that way needs re-running. VO2max, intraday stress and body composition are
not served by the Personal API.
