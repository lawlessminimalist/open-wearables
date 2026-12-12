# TODO

Open work for this fork, kept current as work lands. Read it at session start. Finished items move to `CHANGELOG.md`; this file carries no history.

## Correctness

- Blood pressure on the body page: the field mapping is fixed (`fix-blood-pressure-fields`); once confirmed in production, open the same fix upstream from a clean clone. Still open: the body summary hides any reading older than 24 hours (upstream caps `latest_window_hours` at 24), so a cuff used every few days usually shows nothing. Options: a latest-reading-any-age field, or a blood pressure history chart.
- `User.timezone` is never validated as an IANA name, so a typo would make every summary request for that user fail through `func.timezone`. Add a `ZoneInfo` validator on the user write schemas or a UTC fallback in `_resolve_user_timezone`.
- `archival_repository` buckets archived days in UTC while live rows use the user-local date, so the archive and live merge keys will disagree once archival is enabled.
- A historical chunk that meets the Garmin cooldown fails fast and its window is not re-queued; re-run the historical sync once the cooldown ends. The automatic resume (re-queue the rest of the chain for after the cooldown) was designed on 2026-11-01 and dropped for the simpler backoff; revisit if throttles turn out to last hours.
- The synchronous sync route has no handler for `GarminConnectClientError`, so a user with no linked Garmin key, a revoked key or a 429 surfaces as an unhandled 500.
- The `task_id` stamped by `_current_task_id()` in the sync task is consumed by nothing; wire it into cancel or liveness, or drop the delta.
- `garmin_connect` still raises its own `GarminConnectClientError` family while upstream's providers raise the domain exceptions in `app/utils/exceptions.py` (`ProviderError`, `ProviderRateLimitError`, `ProviderAuthRejectedError`) that the global handlers and the sync task's error classification understand. Porting it would also close the unhandled-500 item above.
- The 2026-12-06 reconcile adopted upstream's refresh-failure handling: a rejected OAuth refresh token now revokes the connection and emits `connection.revoked` instead of marking it expired. Not checked against production: whether any existing connection sits in `expired` and how the portal shows it beside `revoked`.
- Cancelling a sync run does not stop it (2026-12-06 review, not yet reproduced). In `sync_vendor_data` the cancel checkpoint and the memory guard sit before the inner `try`, so the `except SyncCancelledError` branch is unreachable, and the flag is keyed by a run id that is checked once, just after it is created; the next provider or chunk gets a new one. Move both checks inside the `try`, check between days or data types, and key the flag by something that spans the chain. This also resolves the unused `task_id` item above.
- `garmin_connect` workouts pair raw activities with normalized bundles by position (`zip(..., strict=False)` in `_load_data`), so one activity that fails to normalize shifts every later pairing and heart-rate samples are fetched for the wrong workout. Return `(raw, bundle)` pairs from `_build_bundles` (2026-12-06 review, from reading the code).
- `garmin_connect`'s per-day loop logs a failed write and carries on without a rollback or `results.fail(...)`, where upstream's `Sync247Run.step` raises `SwallowedWriteError`. A failed transaction on one night could fail every later write while the run reports success and the cursor advances. Confirm whether `bulk_create_samples` and `create_or_merge_sleep` roll back themselves, then run the per-day work through `step` (2026-12-06 review, from reading the code).
- `create_workout_with_detail` in `event_record_service.py` is an unregistered direct edit to an upstream file; register it as structural or move it under `garmin_connect/`.

- After deploying the 2026-10-31 reconcile, confirm the history backfill restored `garmin_connect` daily totals: once `run_aggregate_backfill` reports done, `ow-sql` should show `series_aggregate` provider day rows for `garmin_connect` steps on dates before 2026-10-31 (the new `garmin-connect-history-rule` copies them; no re-sync needed). Ultrahuman day rows written by upstream's live path before the fork fix would sit one date early; check none exist (production was pre-aggregates, so expected none).
- Local day for the aggregates rollup. Since upstream 8adb8d0b day sums and heart rate come from `series_aggregate`, keyed by `period_start + zone_offset` with a NULL offset read as UTC, and `garmin_connect` and `ultrahuman` intraday samples never set `zone_offset`, so the Brisbane UTC-midnight bug is back for day sums. The chosen fix is to stamp `zone_offset` from `User.timezone` at ingestion (a direct edit in `garmin_connect/`, a small decorate patch on Ultrahuman's sample builder), backfill it on existing rows and re-roll. Then retire the two minutes replacements in `fix-activity-summary-utc-bucketing`, drop the strict xfails in `tests/api/v1/test_timezone_bucketing.py`, and recheck `fix-summary-timezone-echo`, whose claim that dates are anchored to `User.timezone` is false for day sums until then.
- Sleep day keys still disagree for NULL-offset providers. `fix-sleep-summary-utc-bucketing` keys summaries by `User.timezone`, but `night_values` (scores) and `winning_sleep_record_ids` (the `/events/sleep` de-dup) key by UTC, so east of UTC a night's score and session winner sit one local day earlier than its summary. The ingestion fix above resolves it too.
- One activity card mixes day definitions for NULL-offset providers until the ingestion fix: minutes (user timezone, `fix-activity-summary-utc-bucketing`) and steps, energy and heart rate (UTC, upstream rollup). Flagged by the 2026-10-31 review; kept by decision.
- `HealthScoreRepository.get_recovery_summaries` partitions on a bare `cast(recorded_at, Date)`, which follows the session time zone, while `get_with_filters` uses `timezone('UTC', ...)`. Harmless while sessions run in UTC; worth aligning.
- Pre-#1484 health scores with a null `data_source_id` now rank last in upstream's per-day dedupe instead of by their sleep record's source (accepted when `fix-health-score-source-priority` retired). Not checked against production data.

## Frontend (SvelteKit, since upstream 0.10.0)

Upstream replaced the React dashboard; the fork's React edits were dropped at the 2026-10-19 reconcile (`frontend-display-timezone` retired, see `ow-patches/PATCHES.md`). To port onto the Svelte portal:

- Display timezone: the portal formats every datetime with `timeZone: 'UTC'` (`src/lib/utils/format.ts`, `src/lib/syncs/format.ts`, `src/lib/charts/ticks.ts`). Render in the viewed user's `User.timezone` (echoed on sleep and activity summaries by the backend patches), with an optional per-viewer override.
- `User.timezone` field on the user edit form (the API accepts it on PATCH `/users/{id}`).
- Credential-provider connect (done by the Garmin Personal API work below; drop this item when it lands): the portal lists only `has_cloud_api` providers for pairing, so `garmin_connect` can only be connected with `POST /api/v1/users/{user_id}/connections/garmin_connect`. The old providers tab also showed credential providers in their own section.
- `basal_calories_kcal` on the activity view.

## Tooling

- `symbol_hash.py` hashes depend on the interpreter: the system `python3` (3.15) reports unchanged methods as CHANGED, while the baseline was recorded under the backend venv (3.14). Pin `check_upstream.py` and the shadow-drift test to the venv interpreter with a version assert, or normalise the AST dump.
- Compare each wholesale-replace patch's `inspect.signature` with upstream's at install. Two patches in the 2026-10-31 reconcile (`fix-health-score-source-priority`, `fix-spo2-respiratory-missing`) would have raised TypeError on every call after a caller gained arguments, with every guard green.
- Add a lint that imports each `ow-patches/local/*.py` against the merged tree without the fail-fast app import, and make a symbol deleted upstream fail `check_upstream.py` loudly (it printed `[None]` and reported CHANGED). `fix-sleep-summary-utc-bucketing`'s dead `DataPointSeries` import took the whole app down at import.
- `_resolve_user_timezone` is copied in three patch modules and the sleep path queries `User.timezone` two or three times per request; share one helper and pass the value down.
- `fix-hrv-source-unknown`'s `upstream_equivalent_check` (`data_247.py::source=self.provider_name`) already matches the fork's own source edit in `save_sleep_data`; scope it to `_build_activity_samples`.
- Extend `test_ow_patches_column_drift.py` to `self.model.*` and `SeriesType.*` references and result-dict keys, or retire it in favour of the shadow-drift hash.
- Wire `.pre-commit-config.yaml` per clone and add the language-agnostic gate rules for `.env` files, database files, size caps and binary magic bytes.
- The podman/krunkit fix recorded on 2026-09-20 (`brew trust libkrun/krun && brew install krunkit`) was never applied on this machine, yet `podman machine start` and the full backend suite ran clean on 2026-09-22. The root cause of the original `krunkit exited unexpectedly with exit code 2` is unconfirmed, so if it recurs here or on another clone, apply that fix rather than assuming it is permanently resolved.

## Garmin Personal API (implemented on `feat/garmin-personal-api`, not yet deployed)

Replace the `garminconnect` login with Garmin's Personal API so each user links their own Garmin account from the pairing link. Decided 2026-11-01: keys are Fernet-encrypted with `MASTER_KEY` (not set in production yet; set it before deploying, and refuse to store a key without it), and the endpoints the Personal API lacks are accepted as lost.

- Auth: per-user key, `POST personal.connectapi.garmin.com/personalapitoken-service/personal-api/personal-api-key/token` with `Authorization: ApiKey <key>` returns a 24-hour bearer JWT; no refresh token; keys last 30 days to a year.
- Storage: `UserConnection(provider="garmin_connect")`, encrypted key in `refresh_token`, encrypted bearer in `access_token`, its expiry in `token_expires_at`. A failed exchange marks the connection expired.
- Clients: one client per user, resolved from the connection at sync entry and held in a context variable, so the 24 call sites keep `self.client`.
- Linking: a public endpoint the pairing page posts a key to (same trust model as upstream's public OAuth authorize), validated by a token exchange before it is stored; the pairing page lists `garmin_connect` with a key field.
- Endpoint mapping (probe 2026-10-31): unchanged paths for heart rate, daily stats, HRV, activity list and details; `sleep-service/sleep/dailySleep` for sleep; body-battery report for body battery. Dropped (404): VO2max, intraday stress, body composition. Device model (404 on `mylastused`) is reused from the user's existing garmin_connect data source, so history is not split into a second source.
- Delete: the `garminconnect` dependency and pin, email/password/token-store settings, login, session restore, re-auth, MFA and the Redis cooldown.
- Before deploying: set `MASTER_KEY` in the `open-wearables-env` Secret (kubectl patch, never apply; homelab `k8s/manifests/README.md`), then paste your own key on your pairing link, since the existing connection has no key and syncing stops until it does.
- Verified live on 2026-11-01 with the new client: heart rate, daily stats, HRV, the activity search and activity details work. `dailySleep` has stage totals but no `sleepLevels` timeline, so new nights lose the hypnogram. No endpoint names the device (activity summaries carry only `manufacturer`, and the device-service paths 404), so 24/7 rows and workouts reuse the device on the user's existing source; a new user's rows have no device model.
- Still unverified: the FIT download with a binary Accept, and history depth.
- A user can have a device-less `garmin_connect` source beside their device source from before the switch. Find what wrote it, and consider merging it into the device source.
- Day-row duplicates: Ultrahuman can report two different local midnights for the same day when the ring's timezone changes, giving two provider day rows for one date. Check how `daily_activity` picks between them.

## Upstream candidates

These are opened from a clean clone of upstream, never from this checkout: a repository-owner gate on `publish-images.yml`, since forks inherit its nightly schedule; and Ultrahuman's live `_save_daily_activity`, whose `period=CalendarPeriod.local_day(recorded_at)` keeps a +00:00 offset, so every day keys one date early east of UTC while upstream's own history backfill (DayAnchor.LOCAL_MIDNIGHT_NO_OFFSET) keys it correctly. The fork fixes it in `fix-spo2-respiratory-missing` (FORK DELTA 4).
