# Fork Patches Registry

Source of truth for every place this fork diverges from upstream.
See `../FORK.md` for how the patch system works and when to patch versus edit
directly, and the `upstream-reconcile` skill for the merge procedure. Run `python ow-patches/check_upstream.py`
to see whether upstream has caught up to any of these.

Upstream: https://github.com/the-momentum/open-wearables

This file has two halves:

1. **Backend Patches** — runtime monkey-patched via `apply.py`. Each is
   independently toggleable. `check_upstream.py` covers these.
2. **Frontend Patches (Source Edits)** — direct edits to `frontend/src/`,
   not toggleable at runtime (the app is built once and served as static
   assets). Documented for institutional memory.

**`replacement_kind` field.** Each patch declares how it relates to upstream so
`check_upstream.py` can escalate drift correctly:

- `wholesale-replace` (default if omitted) — the patch reimplements an upstream
  method/body. These SHADOW upstream: a `git merge` will not conflict (we never
  edit the upstream source file), so if upstream rewrites the method our copy
  silently wins and drops upstream's changes. Drift on these is a **shadow risk**.
- `decorate` — the patch wraps upstream's method and only post-processes the
  result. It inherits upstream changes; drift is lower-risk (re-verify only).
- `structural` — source edits (schema fields, columns, frontend). Upstream drift
  surfaces as ordinary git conflicts at merge time, so the runtime drift check
  doesn't apply.
- `standalone` — a self-contained helper/function swap with no upstream body to
  go stale.

When in doubt, leave it `wholesale-replace`: a false "re-verify" costs one manual
diff; a missed shadow is how `avg_hrv_rmssd_ms` silently went null.

---

## ⚠ Deployment requirement — the patches must be IN the image

`ow-patches/` lives at the **repo root**, but upstream's backend image is built
with `./backend` as the context. So `ow-patches` is not in that context and
cannot be `COPY`ed by `backend/Dockerfile` (Docker forbids `COPY ../`). If it
isn't put there some other way, `_apply_ow_patches()` in `backend/app/__init__.py`
finds nothing and returns — and **every patch in this file silently no-ops**.
The app boots clean. Nothing logs. The structural halves (DB columns, schema
fields, frontend edits) are still present, so you get the exact
"fields exist but are always null" symptom that a disabled patch produces.

**This happened.** On 2026-08-20 the homelab k8s cluster was found with
`/root_project/ow-patches` **absent** and all 14 patches inert — for weeks. The
deployments had no `volumeMounts` and no `OW_PATCHES_DIR`. The old
`docker-compose.prod.yml` bind-mounted the directory (its comment warned about
precisely this failure), but upstream deleted that file in #1429 and the k8s
manifests never replaced the mount.

Three guards now exist; keep all three:

1. **`Dockerfile.ow-patches`** (repo root) — fork-owned overlay that layers
   `ow-patches` onto the upstream-built backend image and sets
   `OW_PATCHES_DIR` + `OW_PATCHES_REQUIRED`. Both CI
   (`.github/workflows/publish-ghcr.yml`) and `scripts/build-push.sh` build
   through it, and both then assert `apply.py` is present in the result.
2. **`OW_PATCHES_REQUIRED=1`** — makes a missing directory a hard startup
   failure instead of a silent skip. Deployments of this fork should always set
   it. Unset, an unpatched run now at least warns on stderr. Covered by
   `backend/tests/test_ow_patches_guard.py`.
3. **Deployment manifests** must run the overlay image. If you build the
   backend with a plain `podman build ./backend`, you will ship an unpatched
   image again.

Quick check against a running cluster:

```bash
kubectl -n open-wearables exec deploy/app -- ls /root_project/ow-patches/apply.py
```

---

## fix-hrv-source-unknown

- patch_id:                  fix-hrv-source-unknown
- status:                    upstream_candidate
- upstream_url:              https://github.com/the-momentum/open-wearables
- upstream_issue_or_pr:      null
- file:                      backend/app/services/providers/ultrahuman/data_247.py
- symbol:                    Ultrahuman247Data._build_activity_samples
- what_we_changed:           Pass `source=self.provider_name` (not `provider=`) when constructing TimeSeriesSampleCreate so the data_source row carries a non-null source label and consumers don't get back `"unknown"`.
- retire_when:               Ultrahuman247Data._build_activity_samples passes `source=` (not just `provider=`) to TimeSeriesSampleCreate, OR the TimeSeriesSampleCreate constructor itself populates source from provider when source is omitted.
- upstream_equivalent_check: providers/ultrahuman/data_247.py::source=self.provider_name
- rebased_note:              2026-12-06 vs upstream 4fda287f — REBASED. #1964 removed `log_structured` for `get_logger`, so the patch's module-level import raised ImportError and, because apply_patches() re-raises, failed the whole app at import. #2155 dropped series_sample.id, so the copy's `id=uuid4()` was dead. The body is upstream's current one plus `source=`; a diff against upstream shows only that argument. retire_when not met: upstream passes `provider=` only and nothing derives source from it, and source is part of the data_source identity, so running unpatched would mint a second Ultrahuman data_source.
- structural_note:           The same `source=self.provider_name` argument sits as a direct fork edit in upstream's `save_sleep_data` (the sleep EventRecordCreate in the same file), outside the patch. It conflicts loudly if upstream edits that call, which is intended.
- local_patch_file:          ow-patches/local/fix-hrv-source-unknown.py

---

## fix-hrv-nightly-aggregate

- patch_id:                  fix-hrv-nightly-aggregate
- status:                    retired
- retired_in:                upstream commit 09b7b0a ("Oura missed commit and sleep summary metrics"), merged 2026-06-07
- upstream_url:              https://github.com/the-momentum/open-wearables
- upstream_issue_or_pr:      null
- file:                      backend/app/services/summaries_service.py
- symbol:                    SummariesService.get_sleep_summaries
- what_we_changed:           Compute mean SDNN HRV, respiratory rate, and SpO2 over the sleep window padded by ±30min, populating avg_hrv_sdnn_ms / avg_respiratory_rate / avg_spo2_percent on each SleepSummary record (instead of always-null TODOs). Raw intraday samples remain untouched.
- retire_when:               get_sleep_summaries response includes avg_hrv_sdnn_ms as a non-null float when intraday SDNN samples exist within the sleep window.
- retirement_note:           Upstream rewrote get_sleep_summaries to populate avg_hrv_sdnn_ms / avg_respiratory_rate / avg_spo2_percent itself AND added a new avg_hrv_rmssd_ms field. Upstream averages over the EXACT sleep window (we padded ±30min) and does not round SDNN — both are accepted regressions on retirement. Our wholesale-replacement patch was shadowing upstream's new avg_hrv_rmssd_ms (leaving it null), which is why it was retired rather than kept. The marker SLEEP_PHYSIO_WINDOW_PAD never matched upstream (it is unique to our impl), so check_upstream.py could not auto-flag this — see the shadow-audit phase of the `upstream-reconcile` skill.
- upstream_equivalent_check: SLEEP_PHYSIO_WINDOW_PAD
- local_patch_file:          ow-patches/local/fix-hrv-nightly-aggregate.py

---

## fix-pace-null

- patch_id:                  fix-pace-null
- status:                    retired
- upstream_url:              https://github.com/the-momentum/open-wearables
- upstream_issue_or_pr:      https://github.com/the-momentum/open-wearables/pull/1637
- file:                      backend/app/services/event_record_service.py
- symbol:                    EventRecordService.get_workouts
- what_we_changed:           Compute avg_pace_sec_per_km in the workout list response (was hard-coded None) using the same derivation as the detailed view: 1000/average_speed if present, else duration_seconds/(distance_meters/1000), restricted to WORKOUTS_WITH_PACE.
- retired_in:                upstream 7b61152d ("provider and exact-type filters on the workout list", #1637), reconciled 2026-09-20
- retire_when:               Workout list response (get_workouts → Workout.avg_pace_sec_per_km) returns a non-null int for running/walking/cycling workouts that have distance and duration.
- upstream_equivalent_check: pace_sec_per_km
- retirement_note:           2026-09-20: RETIRED. Upstream 7b61152d added a module-level `pace_sec_per_km(distance_meters, seconds)` helper (event_record_service.py) and calls it from the list path with `moving_time_seconds` preferred over `duration_seconds`, so retire_when is met in substance; upstream returns a one-decimal float (300.0) where the patch returned an int, and computes pace for any workout type with distance and time rather than only WORKOUTS_WITH_PACE. Upstream also deliberately dropped the patch's `1000/average_speed` branch because average_speed units differ by provider (Suunto km/h vs m/s), so the patch was wrong for Suunto. The patch had to go regardless: upstream's route now calls `get_workouts(db, user_id, params, include=include)` (#1615) and the patch's copy had no `include` parameter, so every GET /events/workouts would have raised TypeError; it also lacked thirteen new Workout(...) kwargs (heart_rate_min, steps_count, average_speed, max_speed, average_cadence, average_watts, max_watts, moving_time_seconds, elev_high, elev_low, hr_zones, power_zones, segments). Lesson recorded: the `upstream_equivalent_check` marker `_compute_avg_pace_sec_per_km` could never match upstream's differently named helper; markers are a weak signal and the body diff is what found this. Accepted change: pace values are now floats and Suunto workouts, if any, change value (a correction).
- local_patch_file:          ow-patches/local/fix-pace-null.py

---

## fix-calories-total-mislabelled

- patch_id:                  fix-calories-total-mislabelled
- status:                    upstream_candidate
- replacement_kind:          decorate
- upstream_url:              https://github.com/the-momentum/open-wearables
- upstream_issue_or_pr:      null
- file:                      backend/app/services/summaries_service.py
- symbol:                    SummariesService.get_activity_summaries (decorated)
- what_we_changed:           Surface basal energy on ActivitySummary as the fork-only `basal_calories_kcal` field, recovered from upstream's own output as total - active. (Originally also persisted Garmin `bmrKilocalories` and nulled an active-only total; both are upstream since #1801.)
- retire_when:               ActivitySummary carries a basal energy field upstream (any `basal_calories_kcal` or equivalent on the response schema).
- upstream_equivalent_check: basal_calories_kcal
- local_patch_file:          ow-patches/local/fix-calories-total-mislabelled.py

---

## fix-spo2-respiratory-missing

- patch_id:                  fix-spo2-respiratory-missing
- status:                    upstream_candidate
- upstream_url:              https://github.com/the-momentum/open-wearables
- upstream_issue_or_pr:      null
- file:                      backend/app/services/providers/ultrahuman/data_247.py, backend/app/services/providers/ultrahuman/coverage.py
- symbol:                    Ultrahuman247Data.normalize_activity_samples + Ultrahuman247Data._save_daily_activity + ACTIVITY_SAMPLE_SERIES (coverage, structural)
- what_we_changed:           Map Ultrahuman intraday SpO2 (spo2/oxygen_saturation/blood_oxygen) and respiratory rate (respiratory_rate/breath_rate/breathing_rate/breath) tokens to SeriesType.oxygen_saturation and SeriesType.respiratory_rate. Fall back to the Sleep object's `spo2.value` (single nightly average emitted at sleep midpoint) when intraday samples aren't returned.
- retire_when:               get_timeseries response for ultrahuman provider returns at least one record with type=oxygen_saturation or type=respiratory_rate when the user has data for those metrics.
- upstream_equivalent_check: providers/ultrahuman/data_247.py::_RESPIRATORY_TYPES
- rebased_note:              2026-12-06 vs upstream 4fda287f — REBASED (one line). #2155 dropped series_sample.id and with it the `id=uuid4()` argument in `_save_daily_activity`; the copy's was discarded silently by the schema and is removed. `normalize_activity_samples` is unchanged upstream (its flag came from hashing under a different Python; see the tooling note in CHANGELOG 2026-12-06). retire_when not met: upstream's type tuple is still hr/hrv/temp/steps and its coverage map has no SpO2 or respiratory entry. Upstream still keys the daily row with `CalendarPeriod.local_day(recorded_at)`, so FORK DELTA 4 stays.
- local_patch_file:          ow-patches/local/fix-spo2-respiratory-missing.py

---

## fix-sleep-stages-missing

- patch_id:                  fix-sleep-stages-missing
- status:                    upstream_candidate
- upstream_url:              https://github.com/the-momentum/open-wearables
- upstream_issue_or_pr:      null
- file:                      backend/app/services/providers/ultrahuman/data_247.py, backend/app/services/summaries_service.py
- symbol:                    Ultrahuman247Data.normalize_sleep + SummariesService.get_sleep_summaries
- replacement_kind:          decorate
- what_we_changed:           Make Ultrahuman sleep-stage parsing robust to capitalization and key-name variants (deep / Deep Sleep / deep_sleep; stage_time / duration). Always emit the SleepStagesSummary object on SleepSummary responses (with null fields if the source doesn't track stages) so consumers can distinguish "source doesn't expose stages" from "feature not implemented". The summary-side change is now a decorator over upstream's get_sleep_summaries (ensure_stages_object), not a wholesale replacement — see apply.py.
- retire_when:               get_sleep_summary response.data[*].stages is always an object (never null/missing) when sleep records exist, AND ultrahuman sleep stages parse correctly when upstream returns them with the canonical type tokens.
- upstream_equivalent_check: stage_aliases
- local_patch_file:          ow-patches/local/fix-sleep-stages-missing.py

---

## fix-sleep-timezone

- patch_id:                  fix-sleep-timezone
- status:                    local_only
- upstream_url:              https://github.com/the-momentum/open-wearables
- upstream_issue_or_pr:      null
- file:                      backend/app/services/summaries_service.py
- structural_files:          backend/app/models/user.py, backend/app/schemas/responses/activity/summaries.py, backend/migrations/versions/2026_05_05_1200-9b3d4f7a8c21_user_timezone.py
- symbol:                    SummariesService.get_sleep_summaries (decorated; populates timezone / start_time_local / end_time_local)
- replacement_kind:          decorate
- what_we_changed:           Added User.timezone (IANA, VARCHAR(50)) DB column + migration; added timezone, start_time_local, end_time_local fields to SleepSummary; populated them in get_sleep_summaries from the user's timezone. The DB column and migration are structural and not toggleable from apply.py — only the response population is. The population is now a decorator over upstream's get_sleep_summaries (apply_timezone_fields), not a wholesale replacement — see apply.py. With the patch disabled, the columns/fields exist but contain None.
- retire_when:               UserRead response includes a timezone field AND sleep summaries surface a per-record local datetime or a top-level user.timezone the consumer can apply.
- upstream_equivalent_check: start_time_local
- structural_note:           2026-12-06: upstream's tests/api/v1/test_users.py now asserts the whole user response, so three expected dicts carry `timezone` with a FORK DIVERGENCE comment. Conflicts if upstream edits those assertions, which is intended.
- local_patch_file:          ow-patches/local/fix-sleep-timezone.py

---

## fix-activity-summary-utc-bucketing

- patch_id:                  fix-activity-summary-utc-bucketing
- status:                    local_only
- upstream_url:              https://github.com/the-momentum/open-wearables
- upstream_issue_or_pr:      null
- file:                      backend/app/repositories/data_point_series_repository.py
- symbol:                    DataPointSeriesRepository.get_daily_active_minutes + .get_daily_intensity_minutes
- what_we_changed:           Bucket the two daily minutes queries (formerly three; get_daily_activity_aggregates was deleted upstream 2026-10-31) by user-local date instead of UTC. Resolves the bug where workouts crossing a UTC midnight (e.g. a Sunday morning trail run in Brisbane that starts 21:14 UTC Saturday) split across two day-cards in the API and the user's "Sunday" card shows post-run HR (~81/128) instead of trail-run HR (~161/186). Zone-offset-first: honour a populated EventRecord.zone_offset, else `(recorded_at AT TIME ZONE user.timezone)::date`, else UTC.
- retire_when:               DataPointSeriesRepository.get_daily_active_minutes groups by user-local date when the row's zone_offset is NULL (AT TIME ZONE user.timezone or ZoneInfo-based bucketing). A per-row zone_offset cast that reads NULL as +00:00, which upstream already has, does not count. Marker: any reference to `_local_date_bucket_expr` or equivalent timezone-aware bucketing helper in DataPointSeriesRepository.
- upstream_equivalent_check: backend/app/repositories/data_point_series_repository.py::_local_date_bucket_expr
- audit_note:                2026-12-06 vs upstream 4fda287f — KEEP AS-IS. Both methods and `_local_day_window` are byte-identical to the baseline; the CHANGED flag came from hashing under Python 3.15 against hashes recorded under 3.14, fixed in symbol_hash.py the same day. #2020/#2022 source selection added nothing to these two methods. retire_when not met.
- local_patch_file:          ow-patches/local/fix-activity-summary-utc-bucketing.py

---

## fix-garmin-connect-activity-hr-samples

- patch_id:                  fix-garmin-connect-activity-hr-samples
- status:                    retired
- retirement_note:           2026-09-13: RETIRED INTO SOURCE — the second FORK.md section 2 violation found in one day, this time by the new `check_upstream.py --lint` (its targets `garmin_connect/workouts.py` and `garmin_connect/client.py` do not exist upstream). No active shadow was found (workouts.py had not changed since the patch was written), so this is preventive. `GarminConnectClient.get_activity_details`, `_extract_metric_indices`, `GarminConnectWorkouts._save_activity_hr_samples` and the per-activity `load_data` now live in the provider source with behaviour unchanged. Flag set False, removed from `_STANDALONE_PATCHES` and `_EXPECTED_PATCHED`; the identity-drift guard now inspects workouts.py directly. Patch file kept for history.
- upstream_url:              https://github.com/the-momentum/open-wearables
- upstream_issue_or_pr:      null
- file:                      backend/app/services/providers/garmin_connect/workouts.py, backend/app/services/providers/garmin_connect/client.py
- symbol:                    GarminConnectWorkouts.load_data + GarminConnectClient.get_activity_details
- what_we_changed:           After saving each Garmin Connect workout, fetch `client.get_activity_details(activity_id)` and persist its `activityDetailMetrics` HR column as additional `heart_rate` time-series samples. The daily HR endpoint is 2-min sampled and undersamples workout peaks (e.g. May 3 trail run reported max 186 by Garmin but stored max 179). Skips workouts with no HR or under 5 minutes; per-activity errors are caught so one bad activity can't poison the sync.
- retire_when:               GarminConnectWorkouts.load_data calls a per-activity HR-detail endpoint and persists per-second (or sub-minute) heart_rate samples for each workout. Marker: presence of `get_activity_details` (or `activityDetailMetrics`) anywhere in backend/app/services/providers/garmin_connect/.
- upstream_equivalent_check: backend/app/services/providers/garmin_connect/::activityDetailMetrics
- fork_rule_violation:       ⚠ This patch targets `garmin_connect/`, which is FORK-OWNED — FORK.md section 2 says never patch a file the fork owns, because it buys every shadowing hazard and none of the conflict benefit. Same for fix-garmin-connect-rate-limit-backoff. Both should be inlined into the provider source; deliberately NOT done in this change to keep a feature PR separate from a refactor, but it is the reason `workouts.py` and `client.py` contain none of this logic.
- local_patch_file:          ow-patches/local/fix-garmin-connect-activity-hr-samples.py

---

## fix-sleep-summary-utc-bucketing

- patch_id:                  fix-sleep-summary-utc-bucketing
- status:                    local_only
- upstream_url:              https://github.com/the-momentum/open-wearables
- upstream_issue_or_pr:      null
- file:                      backend/app/repositories/event_record_repository.py
- symbol:                    EventRecordRepository.get_sleep_summaries + EventRecordRepository._get_sleep_sessions
- what_we_changed:           When EventRecord.zone_offset is NULL (which is the common case for Garmin Connect / Ultrahuman sync paths), upstream falls back to UTC for the `local_sleep_date` bucketing. Replace the fallback with `(end_datetime AT TIME ZONE user.timezone)::date` so a Sunday-morning Brisbane wake doesn't land on the previous UTC day. When user.timezone is also unset, falls through to UTC (= upstream behaviour) so disabling the patch is safe.
- retire_when:               EventRecordRepository.get_sleep_summaries falls back to a non-UTC source when zone_offset is null (i.e. uses user.timezone or any other timezone-aware mechanism for the wake-date bucket).
- upstream_equivalent_check: backend/app/repositories/event_record_repository.py::func.timezone
- rebased_note:              2026-12-06 vs upstream 4fda287f — REBASED. Upstream replaced `source_priority_order` and the two order dicts with a `SourceRanking` argument, so the patch's module-level import raised ImportError at app import and its signature no longer matched SummariesService's call. Upstream also reads sessions only for the page's nights (`_get_sleep_sessions(first_night, last_night)`), adds `record_id` to each session and attaches `self._sleep_stages(...)` as `sleep_stages`, which the service reads. Both bodies were rebuilt from upstream's; a diff against upstream shows three deltas only: the user-timezone `local_sleep_date` fallback in each function and the lazy physiology-keys lookup. `SourceRanking` is now imported under TYPE_CHECKING so a rename cannot fail the import again. The marker hit is a false positive: it matched upstream's `func.timezone("UTC", ...)`, the fallback this patch replaces. New private upstream dependencies called through `self`: `_sleep_stages`, `_sleep_physiology`; a rename fails per request, not at boot, and the summaries tests cover it.
- local_patch_file:          ow-patches/local/fix-sleep-summary-utc-bucketing.py

---

## fix-health-score-source-priority

- patch_id:                  fix-health-score-source-priority
- status:                    retired
- upstream_url:              https://github.com/the-momentum/open-wearables
- upstream_issue_or_pr:      null
- file:                      backend/app/repositories/health_score_repository.py
- symbol:                    HealthScoreRepository.get_with_filters
- what_we_changed:           When `fill_missing_sleep_scores_task` finds two sleep records for the same night (Garmin + Ultrahuman), it persists two `provider='internal'` scores — one per underlying sleep_record_id. Dedupe at read time: group by (local-date in user.timezone, category), keep the score whose underlying sleep record has the highest-priority source. Resilience/recovery scores without a sleep_record_id pass through untouched. Pagination applied after dedup so total_count reflects what consumers see. No-op when caller filters by `provider`.
- retire_when:               HealthScoreRepository.get_with_filters returns at most one score per (local-date, category) when multiple providers have records for the same night, OR upstream offers an explicit dedupe option.
- upstream_equivalent_check: backend/app/repositories/health_score_repository.py::provider_order
- local_patch_file:          ow-patches/local/fix-health-score-source-priority.py
- retirement_note:           2026-10-31: RETIRED onto upstream a72b05e4 (#1877). Upstream get_with_filters now ranks provider=internal scores per (category, UTC date of recorded_at) by the score's data_source (provider, device type, model, then longest sleep) in a row_number window before pagination; recorded_at is the local wake time stored as UTC, so the UTC date is the local date, and data_source_id is the underlying sleep record's source, so the Garmin + Ultrahuman double-score case is covered. retire_when met. The patch had to go regardless: the caller HealthScoreService.get_scores_with_filters now passes five args (adds provider_order, device_type_order) and unpacks (score, data_source) pairs, so the three-arg copy would raise TypeError on every call; the shadow and installed guards were green throughout. Accepted changes: a provider filter no longer skips the dedupe; pre-#1484 rows with null data_source_id rank last rather than by EventRecord.data_source (not verified against production); non-internal sleep scores are no longer collapsed (the patch wrongly collapsed SDK provider scores with the internal score). The registry previously listed models/health_score.py as a target; the patch never touched it. Flag False, removed from _STANDALONE_PATCHES, _EXPECTED_PATCHED and the column-drift table. Patch file kept for history.

---

## fix-summary-timezone-echo

- patch_id:                  fix-summary-timezone-echo
- status:                    local_only
- upstream_url:              https://github.com/the-momentum/open-wearables
- upstream_issue_or_pr:      null
- file:                      backend/app/services/summaries_service.py
- structural_files:          backend/app/schemas/responses/activity/summaries.py
- symbol:                    SummariesService.get_activity_summaries (decorated; timezone field on each ActivitySummary)
- replacement_kind:          decorate
- what_we_changed:           Echo `user.timezone` as a `timezone` field on each ActivitySummary so the frontend's display-tz selector knows which IANA zone the daily-bucket dates anchor to. Sleep already does this via fix-sleep-timezone. The schema field is added in source (structural); only the population is toggleable from apply.py.
- retire_when:               ActivitySummary response includes a non-null timezone hint when user.timezone is set (or upstream provides an equivalent way for the frontend to know what timezone the daily-bucket dates are anchored to).
- upstream_equivalent_check: backend/app/schemas/responses/activity/summaries.py::timezone: str | None
- local_patch_file:          ow-patches/local/fix-summary-timezone-echo.py

---

## fix-active-minutes-broken

- patch_id:                  fix-active-minutes-broken
- status:                    retired
- retired_in:                upstream #1242 "active minutes as a new series type" (commit 76ffff4). Marked retired 2026-07-26 against upstream/main; NOT YET MERGED into this fork (baseline 06a6435). Behavioral retirement lands with the upstream merge — see retirement_note.
- upstream_url:              https://github.com/the-momentum/open-wearables
- upstream_issue_or_pr:      null
- file:                      backend/app/services/summaries_service.py
- symbol:                    SummariesService.get_activity_summaries
- what_we_changed:           Derive ActivitySummary.active_minutes from intensity_minutes.{light,moderate,vigorous} (HR-based, intraday) when present, instead of the per-minute step bucket which collapses to ~1 for providers that store steps as a single daily total.
- retire_when:               ActivitySummary.active_minutes equals intensity_minutes.light + moderate + vigorous when HR-based intensity is available, OR upstream uses a different active-minutes signal that doesn't collapse to 1 for daily-total step providers.
- retirement_note:           Superseded by upstream #1242 (76ffff4): SeriesType.active_time ("Provider-reported daily active time", minutes) is persisted for Garmin/Oura/Polar/Ultrahuman, aggregated as active_time_minutes, and get_activity_summaries now prefers it over the step heuristic; independently the repo excludes daily-total step rows from the per-minute bucket (data_point_series_repository.py `is_daily_total.isnot(True)`, ~L668) so the fallback returns null instead of collapsing to 1 — satisfying the second retire_when clause. Keeping our override is strictly worse: our intensity-band derivation now SHADOWS upstream's more authoritative active_time signal (the composed get_activity_summaries never reads active_time_minutes). CAVEAT — retired ahead of the merge: the PATCHES_ENABLED flag is False, but active_minutes is currently still computed by the composed fix-calories-total-mislabelled base_impl (they share the wholesale get_activity_summaries replacement), so the flag flip is bookkeeping until (a) upstream/main is merged and (b) fix-calories-total-mislabelled is rebased to a decorator over upstream's get_activity_summaries. Run the pytest verification at that point, not now. garmin_connect (fork-only) does not emit SeriesType.active_time, so post-merge its active_minutes falls to the step path which now returns null (honest) rather than 1 — accepted regression.
- upstream_equivalent_check: active_mins = light + moderate + vigorous
- local_patch_file:          ow-patches/local/fix-active-minutes-broken.py

---

## fix-garmin-connect-rate-limit-backoff

- patch_id:                  fix-garmin-connect-rate-limit-backoff
- status:                    retired
- replacement_kind:          wholesale-replace
- retirement_note:           2026-09-13: RETIRED INTO SOURCE. Both target files are fork-only (`garmin_connect/` does not exist upstream), so per FORK.md section 2 this should never have been a patch — it bought every shadowing hazard and no upstream-conflict benefit. The hazard bit: e88508db (2026-08-29) added `save_vo2max_for_range` + `"vo2_max"` to the real `load_and_save_all`, and this patch's wholesale copy silently shadowed it, so garmin_connect VO2max never synced in production for two weeks (no error, no failing test — the rate-limit tests stubbed only the five per-day methods). Found by the 2026-09-13 reconcile audit. Now: `GarminConnectRateLimitError`, the classifier helpers, the Redis cooldown (`cooldown_remaining` / `_record_rate_limit` / `_clear_rate_limit`), `_blocked_for`, `_login`, `_get_api`, `_call_with_reauth` live in `client.py`; the abort-on-`GarminConnectClientError` + cooldown pre-flight `load_and_save_all` lives in `data_247.py` (with the VO2max block restored). Behaviour unchanged otherwise. `tests/providers/garmin_connect/test_garmin_connect_rate_limit.py` now targets the client module (its `patch_module` fixture name is kept). Flag set False, removed from `_STANDALONE_PATCHES` and `_EXPECTED_PATCHED`. The patch file is kept for history and is no longer loaded.
- upstream_url:              https://github.com/the-momentum/open-wearables
- upstream_issue_or_pr:      null
- file:                      backend/app/services/providers/garmin_connect/client.py, backend/app/services/providers/garmin_connect/data_247.py
- symbol:                    GarminConnectClient._login + ._get_api + ._call_with_reauth, GarminConnect247Data.load_and_save_all
- what_we_changed:           Stop the credential-based Garmin Connect sync from self-inflicting an IP-level rate-limit ban. (1) Added `GarminConnectRateLimitError` and classify 429 / Cloudflare-challenge / "all login strategies exhausted" failures as rate-limiting rather than auth failures — `_call_with_reauth` no longer re-logs-in on them (upstream's auth-marker list matched "403" and "login", so a Cloudflare 403 cost two login storms instead of one). (2) `_get_api` refuses to attempt login while blocked, using an in-process `_blocked_until` plus a Redis cooldown key, so the remaining ~149 iterations of a run fail instantly without network I/O. (3) The Redis cooldown escalates geometrically per consecutive strike (30m → 1h → 2h → 4h, capped 6h, reset on success) so the hourly beat schedule stops re-hammering. (4) `load_and_save_all` pre-flight-checks the cooldown, breaks out of BOTH loops on the first rate-limit instead of swallowing it per (date, data_type), and re-raises so the run is recorded failed rather than silently `partial` with zero records. Genuinely transient errors retry with bounded exponential backoff + jitter, honouring `Retry-After`. Non-rate-limit per-day errors are still swallowed and logged exactly as before.
- why:                       `load_and_save_all` loops ~30 dates × 5 data types with a blanket `except Exception` that cannot tell "no stress data today" from "we are 429'd". Because `_get_api` only assigns `self._api` after a *successful* login, a failed login left it `None` and every one of the ~150 iterations re-attempted a full login — and the underlying `garminconnect` client tries five strategies per login, sleeping ~16–20s inside the portal strategy. That is up to ~750 auth requests per run, hourly, with overlapping runs. Observed 2026-08-20: every hourly run finishing `partial`, `garmin_connect` data stuck since 2026-08-03, logs a solid wall of `429 — IP rate limited by Garmin` and `HTTP 403 (Cloudflare bot challenge)`. Same failure class as the Ultrahuman refresh bug: an unrecoverable auth error treated as a recoverable per-day error.
- retire_when:               GarminConnectClient distinguishes rate-limit/WAF rejections from ordinary auth failures and stops re-attempting login once blocked, AND load_and_save_all aborts the run instead of continuing through every remaining (date, data_type) pair.
- upstream_equivalent_check: backend/app/services/providers/garmin_connect/::GarminConnectRateLimitError
- local_patch_file:          ow-patches/local/fix-garmin-connect-rate-limit-backoff.py

---

## fix-provider-prefix-shadowing

- patch_id:                  fix-provider-prefix-shadowing
- status:                    upstream_candidate
- replacement_kind:          standalone
- upstream_url:              https://github.com/the-momentum/open-wearables
- upstream_issue_or_pr:      null
- file:                      backend/app/schemas/enums/provider.py
- symbol:                    ProviderName.from_source_string
- what_we_changed:           Match provider values LONGEST-FIRST instead of in enum declaration order, and normalise ` ` / `-` to `_` before matching. Upstream iterates `for provider in cls` and returns the first value that is a substring of the source, so `GARMIN = "garmin"` (declared line 9) always beat `GARMIN_CONNECT = "garmin_connect"` (line 10) — `"garmin" in "garmin_connect"` is True, making GARMIN_CONNECT unreachable through this function. Generic flaw: any provider value that is a prefix of another shadows it.
- why:                       The result is PERSISTED, not just displayed. `infer_provider_from_source` delegates here and runs on the write path in event_record_repository.py:57/:190 and data_point_series_repository.py:181/:341 (line numbers as of 2026-09-13), so every data_source row for garmin_connect stored `provider='garmin'`. That surfaced as `provider: "garmin"` alongside `source: "garmin_connect"` on the summaries endpoints, and — worse — provider-priority resolution (summaries_service.py `_filter_by_priority`, plus fix-health-score-source-priority) ranked garmin_connect in GARMIN's slot, so the wrong source could win a de-duplication against Ultrahuman for the same night.
- structural_note:           Upstream's own test `backend/tests/schemas/test_provider_name.py` asserts `("garmin_connect", ProviderName.GARMIN)` — it codifies the bug. That case is changed to GARMIN_CONNECT with an inline FORK DIVERGENCE comment. This is a STRUCTURAL edit to an upstream test file and will surface as a git conflict on future merges; that is intended, so the divergence gets re-examined rather than silently reverted.
- migration:                 backend/migrations/versions/2026_08_20_0600-c4d5e6f7a8b9_fix_garmin_connect_provider_mislabel.py repairs rows already written. Scoped to rows whose `source` identifies garmin_connect, so official-garmin rows are untouched, and skips rows that would collide with uq_data_source_identity.
- retire_when:               ProviderName.from_source_string resolves "garmin_connect" to ProviderName.GARMIN_CONNECT. Marker: any longest-match / sorted-by-length logic or an explicit alias table inside from_source_string.
- upstream_equivalent_check: backend/app/schemas/enums/provider.py::key=lambda
- audit_note_2: 2026-09-20 vs upstream 4aa4dbf5 — KEEP. Upstream 2e888c61 (#1634) replaced `GOOGLE = "google"` with `HEALTH_CONNECT = "health_connect"` and `GOOGLE_HEALTH = "google_health"`; from_source_string body unchanged (still declaration-order first-substring). Neither new value is a prefix or superstring of another, so longest-first handles them unchanged; "google" itself now resolves to UNKNOWN on both sides (upstream aliases it separately in constants/sdk_providers.py and constants/provider_urls.py). The FORK DIVERGENCE case in test_provider_name.py merged cleanly and is intact.
- local_patch_file:          ow-patches/local/fix-provider-prefix-shadowing.py

---

## celery-late-acks

- patch_id:                  celery-late-acks
- status:                    local_only
- replacement_kind:          structural
- upstream_url:              https://github.com/the-momentum/open-wearables
- file:                      backend/app/integrations/celery/core.py, backend/app/integrations/celery/tasks/sync_vendor_data_task.py
- symbol:                    create_celery (conf.update) + sync_vendor_data (@shared_task decorator)
- what_we_changed:           PER-TASK `@shared_task(acks_late=True)` on `sync_vendor_data`, `broker_transport_options["visibility_timeout"] = 6h`, and `worker_prefetch_multiplier=1`. NOT set globally: 7d3aa89d originally set `task_acks_late` + `task_reject_on_worker_lost` in `create_celery`; 7fcbfb6b moved to per-task because a global flag opts in every task that never proved itself idempotent, and `task_reject_on_worker_lost` only matters on the prefork pool (this worker runs `--pool=threads`). `worker_prefetch_multiplier=1` is REQUIRED with late acks: at the default of 4 a worker holds three unstarted messages unacked for the whole duration of the running one, and they can exceed `visibility_timeout` and be redelivered to a second worker. (Entry corrected 2026-09-13 — it described the 7d3aa89d state.)
- why:                       Celery's default acks a message on RECEIPT, before the task runs. A long historical backfill killed by a pod rollout is therefore lost outright — no redelivery — and its `sync:status:run:*` Redis record is frozen at `in_progress` until the ~24h TTL. That is what presents in the UI as a "hanging sync": the run is not slow, it no longer exists. Observed 2026-08-29 — two year-long backfills (ultrahuman `pull_3c24a7708dd343c7`, garmin_connect `pull_82a3a6ce18c64874`) started 05:56Z, were orphaned by one of that day's four deploys, and left no trace in any queue: all four queues at depth 0, `unacked` empty, `inspect active/reserved` empty.
- structural_note:           This is a STRUCTURAL edit to an upstream file, not a runtime patch. Celery config is read once at worker startup, so `apply.py` cannot reach it — and per FORK.md section 2 a patch would buy shadowing hazard with no conflict benefit. It will surface as a git conflict on future merges; that is intended.
- safety:                    Late acks are only safe for idempotent tasks. They are safe here because ingest is upsert-based (`ON CONFLICT` on `uq_data_point_series_source_type_time`), so a redelivered task re-runs without duplicating rows. **`visibility_timeout` MUST stay above the longest task**: with late acks the message is unacked for the task's whole duration, and if the timeout elapses first Redis redelivers it to another worker and the same backfill runs twice concurrently — exactly how garmin_connect got IP rate-limited and then account-locked. Celery's default is 1 hour; a year-long backfill exceeds it.
- deliberately_not_set:      `task_time_limit` / `task_soft_time_limit`. The worker runs `--pool=threads` (`scripts/start/worker.sh`) and Celery enforces time limits only on the prefork pool, so setting them would be inert config that reads as protection. Bound the provider HTTP calls instead, or move to prefork.
- deployment:                Pairs with `terminationGracePeriodSeconds: 600` on the celery-worker Deployment (homelab repo). At the previous 30s a backfill had no chance to drain — the 90-day Ultrahuman backfill alone takes ~3m20s.
- known_gap_resolved:        2026-09-13: upstream #1448 (7bc9c27e / 46d035e5) is merged. `close_stale_sync_runs_task.close_stale_sync_runs` runs every `sync_run_sweep_interval_seconds` (1800s), marks runs older than `sync_run_stale_after_hours` (2h) as `SyncStatus.STALE` after a Redis liveness pre-check (`last_event_at`), so an orphaned run is no longer visible until its TTL. `gc_stuck_backfills` was removed upstream (#1591). Historical: a fork reaper was written on 2026-08-30 and deleted on discovering it duplicated #1448.
- dead_metadata:             `sync_vendor_data_task.py` stamps `"task_id": _current_task_id()` into the `started` event metadata (FORK DELTA comment says it is for matching a cancel request to the Celery task and for liveness). Nothing consumes it: cancellation is a Redis flag keyed by run_id (`sync_cancel_service.request_cancel`), and the stale sweep uses the event timestamp. Harmless; either wire it or drop the delta to shrink the reconcile surface.
- crash_loop_caveat:         Late acks assume the task eventually succeeds. A task that fails DETERMINISTICALLY is never acked and is redelivered every `visibility_timeout` forever — Celery counts retries, not redeliveries, so nothing gives up. Observed 2026-08-30: a 1-year backfill OOM-killed the worker (exitCode 137) ~3m in, was redelivered at exactly +6h, and OOM'd again, orphaning another run record each cycle. Mitigated by `historical-sync-chunking` below; the ceiling itself is still unbuilt.
- reconcile_note:            2026-12-06 vs upstream 4fda287f — kept. Upstream now sets `acks_late=True` on several other tasks and its extensions comment recommends it for long ones, but `sync_vendor_data` is still a bare `@shared_task(name=...)`, so retire_when is not met. The merge kept the fork's decorator; #1964's logger change conflicted on the imports only.
- retire_when:               Upstream sets `acks_late=True` on `sync_vendor_data` or `task_acks_late` in `create_celery` (or documents an equivalent restart-safety story). Checked 2026-09-13 against 53de57ca: upstream's `sync_vendor_data` is still a bare `@shared_task`.

---

## ci-publish-images-upstream-only

- patch_id:                  ci-publish-images-upstream-only
- status:                    local_only
- replacement_kind:          structural
- upstream_url:              https://github.com/the-momentum/open-wearables
- file:                      .github/workflows/publish-images.yml
- symbol:                    jobs.validate.if
- what_we_changed:           Added `if: github.repository_owner == 'the-momentum'` to the `validate` job. `build` and `merge` depend on it via `needs`, so on the fork the whole workflow is skipped instead of attempting a push to `themomentum/*` on Docker Hub with secrets the fork does not have.
- why:                       The workflow is on a nightly `schedule`, which runs on the fork's default branch too. Every night from at least 2026-09-05 it failed at "Log in to Docker Hub" after ~20s — noise in the Actions tab and a standing attempt to publish to someone else's registry. The fork publishes through the fork-owned `publish-ghcr.yml`. The workflow was ALSO disabled in the fork's repository settings (`gh workflow disable`) on 2026-09-13 so it stops before this lands; the `if:` is the durable, merge-visible half.
- structural_note:           One-line edit to an upstream file; conflicts if upstream touches the `validate` job header, which is intended. Candidate upstream contribution (forks hit this generically) — but open it from a clean upstream clone, never from this checkout (see FORK.md section 5 / the block-upstream-pr hook).
- retire_when:               Upstream gates publish-images.yml on its own repository (any `github.repository`/`repository_owner` condition on the publish jobs), or moves the schedule trigger somewhere forks do not inherit.
- upstream_equivalent_check: .github/workflows/publish-images.yml::repository_owner

## garmin-connect-history-rule

- patch_id:                  garmin-connect-history-rule
- status:                    local_only
- replacement_kind:          structural
- upstream_url:              https://github.com/the-momentum/open-wearables
- file:                      backend/app/constants/series_types/history_rules.py
- symbol:                    HISTORY_RULES
- what_we_changed:           Added a HistoryRule for ProviderName.GARMIN_CONNECT covering its daily totals (steps, active and basal energy, floors, distance, exercise_time; where is_daily_total IS TRUE) with DayAnchor.UTC_DATE, after upstream's Garmin rules.
- why:                       2026-10-31: upstream's rollup skips is_daily_total samples and the live mirror only copies samples with a period, so garmin_connect daily totals written before that reconcile would vanish from activity summaries. garmin_connect stores each total at 00:00 UTC of Garmin's own calendar date, which is what UTC_DATE reads. This replaces a full historical re-sync through the rate-limited login. tests/providers/garmin_connect/test_garmin_connect_aggregates.py fails without the rule.
- structural_note:           One tuple entry in an upstream file; conflicts when upstream edits the neighbouring Garmin rules, which is intended. HISTORY_RULES is read at import of aggregate_backfill_repository, so a runtime patch would be order-dependent.
- retire_when:               Never while garmin_connect is fork-only; drop with the provider (or once every garmin_connect history row has been backfilled and the provider stops writing period-less totals).
- upstream_equivalent_check: backend/app/constants/series_types/history_rules.py::GARMIN_CONNECT
- local_patch_file:          null (direct source edit, marked FORK in the file)

---

## garmin-personal-api-pairing

- patch_id:                  garmin-personal-api-pairing
- status:                    local_only
- replacement_kind:          structural
- upstream_url:              https://github.com/the-momentum/open-wearables
- file:                      backend/app/api/routes/v1/connections.py, frontend/src/routes/users/[id]/pair/+page.server.ts, frontend/src/routes/users/[id]/pair/+page.svelte, frontend/src/lib/server/api.ts
- symbol:                    link_garmin_personal_api_key, connect_credential_provider_endpoint, pair page load + garminKey action
- what_we_changed:           A `POST /users/{user_id}/connections/garmin_connect/api-key` (authorized like OAuth authorize since 2026-12-06) that validates a Garmin Personal API key with Garmin and stores it encrypted; the fork's admin credential route now points garmin_connect at it. The pairing page loads key-paired providers (fork-owned lib/server/garminKey.ts) and renders a key card (fork-owned GarminKeyChoice.svelte) with a `garminKey` form action.
- why:                       2026-11-01: garmin_connect moved to per-user Personal API keys so every user can link their own Garmin account from the pairing link, as OAuth providers already do.
- structural_note:           Small additions to three upstream files, each marked FORK; the logic lives in fork-owned files. Conflicts when upstream edits the pairing page or the connections routes, which is intended.
- retire_when:               Never while garmin_connect is fork-only; drop with the provider.
- upstream_equivalent_check: backend/app/api/routes/v1/connections.py::garmin_connect/api-key
- rebased_note:              2026-12-06 vs upstream 4fda287f — upstream put the pairing link behind a connect token (`ConnectAuthDep`, `X-Open-Wearables-Connect-Token`) and its authorize route now refuses a caller without one. The key route followed the old public model, so after the merge it would have been the one way left to attach a credential to a user by id alone. It now takes the same dependency and the same user-scope check, the pairing page's garminKey action forwards the link's token, sets the pairing cookie for the success page as `connect` does, and shows the invalid-link message on 401/403. `apiPublicPost` in upstream's frontend/src/lib/server/api.ts gained an optional headers argument for this (a fourth small structural edit).
- local_patch_file:          null (direct source edits, marked FORK)

---

## fix-blood-pressure-fields

- patch_id:                  fix-blood-pressure-fields
- status:                    upstream_candidate
- replacement_kind:          structural
- upstream_url:              https://github.com/the-momentum/open-wearables
- file:                      frontend/src/lib/body/types.ts, frontend/src/lib/body/metrics.ts, frontend/src/lib/body/body.spec.ts
- symbol:                    BloodPressure type, bodyGroups blood pressure reading, BloodPressure contract test
- what_we_changed:           The portal typed BloodPressure as `{ systolic, diastolic }`, but the API's `BloodPressure` (docs/openapi.json) sends `avg_systolic_mmhg`, `avg_diastolic_mmhg`, min/max and `reading_count`, so the body page's blood pressure reading was always empty. The type and `bodyGroups` now use the API fields, and a contract test checks the fixture's keys against the OpenAPI schema.
- why:                       2026-11-01: blood pressure from a connected cuff never showed on the body page. Introduced upstream with the SvelteKit portal (8ce9aa99) and still present at 8adb8d0b; the upstream test used the frontend's assumed shape, so it passed. The body summary's separate 24-hour freshness window is upstream design and is not changed here.
- structural_note:           Edits to three upstream files, marked FORK. Conflicts if upstream touches the body type or metrics, which is the cue to check whether it fixed the mapping.
- retire_when:               Upstream's frontend/src/lib/body/types.ts types BloodPressure with the API's avg_systolic_mmhg / avg_diastolic_mmhg fields. Planned upstream PR from a clean clone after this is confirmed in production.
- upstream_equivalent_check: frontend/src/lib/body/types.ts::avg_systolic_mmhg
- local_patch_file:          null (direct source edits, marked FORK)

---

## fix-vital-cards-unnamed-source

- patch_id:                  fix-vital-cards-unnamed-source
- status:                    upstream_candidate
- replacement_kind:          structural
- upstream_url:              https://github.com/the-momentum/open-wearables
- file:                      frontend/src/lib/components/body/VitalTrends.svelte, frontend/src/lib/components/body/VitalTrend.svelte
- symbol:                    VitalTrends card label, VitalTrend device line
- what_we_changed:           The body page draws one vital card per device. `toSeries` appends the device to a series label when a vital arrives from more than one, but the card takes the vital's fixed label and drops it, so the cards read as duplicates with different numbers. Each card that shares its vital with another now shows its device under the title.
- why:                       2026-12-12: a user with a ring, a watch and a scale saw two or three identical-looking cards per vital. Present upstream at 4fda287f.
- structural_note:           Edits to two upstream files, marked FORK DIVERGENCE. Conflicts if upstream touches the card label, which is the cue to check whether it names the source itself.
- retire_when:               Upstream's VitalTrends names the device or provider on a card whose vital comes from more than one source, or merges the sources into one card.
- upstream_equivalent_check: frontend/src/lib/components/body/VitalTrends.svelte::series.device
- local_patch_file:          null (direct source edits, marked FORK)

---

## garmin-connect-default-priority

- patch_id:                  garmin-connect-default-priority
- status:                    local_only
- replacement_kind:          structural
- upstream_url:              https://github.com/the-momentum/open-wearables
- file:                      backend/app/schemas/enums/provider.py
- symbol:                    DEFAULT_PROVIDER_PRIORITY
- what_we_changed:           Added `ProviderName.GARMIN_CONNECT: 15` to the default provider priority map, appended after upstream's 14 entries so no upstream number moves.
- why:                       Upstream #1603 seeds a priority row for every provider at startup from this map, and its test `test_default_order_covers_every_connectable_provider` requires every ProviderName except UNKNOWN/INTERNAL to be present. The fork-only garmin_connect provider was missing, so that test failed after the 2026-10-19 reconcile, and a fresh deployment would have given garmin_connect a next-free number instead of a deliberate one. Existing databases keep the priority rows they already have.
- structural_note:           One-line edit to an upstream file; conflicts when upstream adds a provider to the map, which is intended.
- retire_when:               Never while garmin_connect is fork-only; drop with the provider.
- upstream_equivalent_check: backend/app/schemas/enums/provider.py::GARMIN_CONNECT: 

---

# Frontend Patches (Source Edits)

These changes live directly in `frontend/src/` and are **not toggleable** via
`apply.py` — the frontend is built once and served as static assets, so a
runtime monkey-patch wouldn't make sense. They're listed here for the same
reason as the backend patches: institutional memory of where we've diverged
from upstream so future developers (and `check_upstream.py` reviews of the
companion backend changes) have the full picture.

To revert a frontend patch, revert the source files via `git checkout
upstream/main -- <files>`. There's no flag to flip.

---

## frontend-display-timezone

- patch_id:           frontend-display-timezone
- status:             retired
- replacement_kind:   structural
- upstream_url:       https://github.com/the-momentum/open-wearables
- files:
  - frontend/package.json (added `date-fns-tz`)
  - frontend/src/lib/dates.ts                       (new helper module)
  - frontend/src/contexts/display-timezone.tsx       (new context)
  - frontend/src/components/common/timezone-selector.tsx (new selector)
  - frontend/src/components/user/sleep-section.tsx   (formatInTz)
  - frontend/src/components/user/activity-section.tsx (comment only — this
    section renders daily-bucket calendar dates via parseApiDate and
    deliberately does NOT use formatInTz; see what_we_changed below)
  - frontend/src/components/user/scores-section.tsx  (formatInTz)
  - frontend/src/components/user/workout-section.tsx (formatInTz)
  - frontend/src/components/user/profile-section.tsx (timezone field on Edit form)
  - frontend/src/lib/utils/timeseries.ts             (prepareHrChartData accepts tz)
  - frontend/src/lib/api/types.ts                    (UserRead/UserUpdate.timezone, SleepSummary.timezone/start_time_local/end_time_local, ActivitySummary.timezone/basal_calories_kcal)
  - frontend/src/routes/_authenticated/users/$userId.tsx (DisplayTimezoneProvider + TimezoneSelector mounted)
- what_we_changed:    Two distinct timezones in the dashboard:
  1. **User Timezone** (User.timezone IANA, settable from the profile edit
     dialog or PATCH /users/{id}). Anchors backend daily-bucket dates.
  2. **Display Timezone** (ephemeral, view-only). DropdownMenu picker at the
     top of the user dashboard. **Defaults to the viewed user's User.timezone**,
     falling back to UTC only when that is unset. Persisted in localStorage
     keyed per user_id — but only an EXPLICIT pick is stored, so the default
     keeps tracking User.timezone if it later changes. Drives `formatInTz(...)`
     for every UTC datetime rendered in sleep / activity / scores / workout
     sections plus the HR-during-sleep and HR-during-workout chart axes.
     Does NOT modify data.
  Calendar dates from daily-bucketed summaries (e.g. ActivitySummary.date
  "2026-05-03") are deliberately rendered in UTC anchor so the day label
  ("May 3") stays stable as the developer toggles the display tz.
- retire_when:        Upstream ships a similar two-timezone model (one stored,
  one display) — would surface as `User.timezone` in upstream + a display-tz
  context provider on the user dashboard.
- discovery:          `grep -r 'formatInTz\|DisplayTimezoneProvider\|date-fns-tz' frontend/src/`
- retirement_note:    2026-10-19 vs upstream d18304f8 (0.10.0). Upstream replaced the React
  dashboard with a SvelteKit portal (8ce9aa99 and the `ui:` series, #1786 cookie
  sessions). Every file this patch edited was deleted upstream, so the reconcile
  took upstream's frontend wholesale and removed the fork's React additions
  (dates.ts, display-timezone.tsx, timezone-selector.tsx, sleep.test.ts, the
  date-fns-tz dependency, and the fork's credential-provider section in the
  providers tab and the $userId page). ACCEPTED REGRESSION until ported: the
  Svelte portal renders every datetime with `timeZone: 'UTC'`
  (frontend/src/lib/utils/format.ts, syncs/format.ts, charts/ticks.ts) and has no
  User.timezone field on the profile form, no display-timezone picker, and no
  UI for connecting a credential-based provider (garmin_connect is connected via
  `POST /api/v1/users/{user_id}/connections/garmin_connect`). The backend half
  (User.timezone, timezone echoes, local-date bucketing) is unaffected. Port
  tracked in TODO.md.

## celery-worker-signal-forwarding

- patch_id:                  celery-worker-signal-forwarding
- status:                    retired
- replacement_kind:          structural
- upstream_url:              https://github.com/the-momentum/open-wearables
- file:                      backend/scripts/start/worker.sh
- symbol:                    worker.sh (trap + background both workers + wait loop)
- what_we_changed:           The script is PID 1 in the celery-worker container. It now traps TERM and INT, forwards the signal to every process in the container (`kill -s TERM -- -1`), starts both celery workers in the background, and waits until both have exited.
- why:                       The kernel ignores a default-disposition SIGTERM sent to PID 1, and bash does not forward signals to a child it is waiting on, so upstream's script never delivered the kubelet's SIGTERM to either celery process. Every rollout therefore ran the full 600s terminationGracePeriodSeconds (set for celery-late-acks) and ended in SIGKILL, and under the Recreate strategy the platform had no worker for those ten minutes. Observed 2026-09-12 22:10-22:20Z: the old pod's log showed only sub-second beat tasks, no long sync, yet it was killed at the end of the grace period. The forwarding was simulated with two fake TERM-handling workers before landing; the real fix is verified on the next image rollout by the pod ending well inside the grace period.
- structural_note:           Structural edit to an upstream script (upstream's copy is byte-identical to the pre-fix fork copy), so it conflicts on merge; intended. Upstream candidate: any Kubernetes user of this image has the same problem.
- retire_when:               Upstream's worker.sh (or the image entrypoint) forwards SIGTERM to the celery processes, e.g. via `exec`, `trap`, or a tini/dumb-init entrypoint.
- upstream_equivalent_check: backend/scripts/start/worker.sh::trap
- retirement_note:           2026-10-19 vs upstream d18304f8 (0.10.0) — RETIRED. Upstream #1771 (456b8250) rewrote worker.sh to trap TERM/INT, forward SIGTERM to both celery pids, and wait for each to exit (with bash-5 interrupted-wait handling), which satisfies retire_when. Took upstream's script verbatim. Difference accepted: upstream signals the two worker pids rather than `kill -- -1` (every process in the container), which is equivalent here since the workers are the only children; and the container now exits when the CPU worker exits, after stopping the I/O worker.

---

## historical-sync-chunking

- patch_id:                  historical-sync-chunking
- status:                    local_only
- replacement_kind:          structural
- upstream_url:              https://github.com/the-momentum/open-wearables
- file:                      backend/app/services/providers/base_strategy.py, backend/app/integrations/celery/tasks/sync_vendor_data_task.py, backend/app/api/routes/v1/sync_data.py
- symbol:                    BaseProviderStrategy.start_historical_sync, sync_vendor_data, cancel_sync_run (new route)
- what_we_changed:           `start_historical_sync` now splits the window into `HISTORICAL_CHUNK_DAYS` (30) chunks and dispatches them as a sequential Celery `chain` of immutable signatures, instead of one task spanning the whole range. Added an RSS guard (`app/utils/memory_guard.py`) polled per provider, a cooperative cancel flag (`app/services/sync_cancel_service.py`), and `POST /sync/runs/{run_id}/cancel`.
- why:                       Upstream sends the entire range as one task. For a year that is one message holding one SQLAlchemy session across 365 days x 5 per-day endpoints plus every activity in the window; it OOM-killed the worker on 2026-08-30 and, because of `celery-late-acks`, was redelivered every 6h to OOM again in an unbounded crash loop. Chunking bounds memory and wall-clock by construction: every chunk finishes far inside `visibility_timeout`, a failure costs one chunk, and completed chunks stay committed.
- why_chained_not_parallel:  Request volume is the binding constraint on the REST providers (FORK.md section 2). Firing 13 concurrent chunks at Garmin is precisely what got this account IP rate-limited and then locked. `.si()` immutable signatures because each chunk takes explicit kwargs and must not receive the previous chunk's return value positionally.
- why_not_celery_settings:   `worker_max_memory_per_child` / `worker_max_tasks_per_child` recycle a *child process* and are enforced only on the prefork pool. This worker runs `--pool=threads`, so both are inert here — the same reason `celery-late-acks` declines to set `task_time_limit`. There is no Python equivalent of Go's GOMEMLIMIT; `resource.setrlimit(RLIMIT_AS)` caps address space process-wide and would surface as a MemoryError from an arbitrary thread. Hence an explicit RSS checkpoint instead.
- why_flag_not_revoke:       `control.revoke(terminate=True)` sends SIGTERM to the executing process. On a threads pool that kills the worker and every other task sharing it — the same blast radius that made one OOM take down two syncs. Cancellation is therefore cooperative, mirroring `set_garmin_cancel_flag`.
- upstream_overlap:          Checked before building (2026-08-30). Upstream chunks at the *request* level only (`oura/data_247.py` `_CHUNK_DAYS = 30`, `suunto/data_247.py` `_fetch_in_chunks`) to satisfy provider API window caps — inside a single task, so it addresses neither memory nor redelivery. Upstream PR #1448 adds the stale-run sweep and `emit_sync_cancelled` but **no cancel endpoint** and nothing on chunking or memory.
- structural_note:           STRUCTURAL edits to upstream files. `base_strategy.py` was previously identical to upstream, so this creates new divergence that will conflict on merge; that is intended. `sync_cancel_service.py` and `memory_guard.py` are new fork-owned modules, deliberately NOT additions to `sync_status_service.py`, because #1448 rewrites large parts of that file and a new-file add reconciles more cleanly than a conflict inside a rewritten module.
- reconcile_watch:           Upstream PR #1501 refactors `load_and_save_all` heavily (`Sync247Result`, `Sync247Run.step`, `resolve_window`). `fix-garmin-connect-rate-limit-backoff` wholesale-replaces that exact method, so it will silently shadow #1501 on merge. Diff it before trusting it.
- reconcile_note:            2026-09-13 (upstream 53de57ca): #1448 landed (`SyncRun` table, `emit_sync_*` renames, `run_status_from`, `try_record_data_types`, stale sweep) and #1591 REMOVED the Garmin backfill cancel/retry endpoints and `gc_stuck_backfills`. The fork's `POST /sync/runs/{run_id}/cancel` and `SyncCancelledError` branch were re-applied on top; the cancel branch now calls `emit_sync_cancelled(..., scope=sync_scope)` (upstream's name, was the fork alias `cancelled`). base_strategy.py chunking auto-merged (upstream only added `webhook_subscription_per_user`). retire_when still unmet: upstream sends one task per historical sync and has no pull-provider cancel endpoint.
- test_divergence:           2026-10-19: upstream's `test_sync_vendor_data_success` now sets `mock_strategy.data_247 = None` (FORK DIVERGENCE comment). With #1501 an auto-MagicMock data_247 fails the 24/7 run, and the fork's cursor guard then correctly refuses to advance last_synced_at, which that upstream assertion expects.
- reconcile_note_3:          2026-12-06 vs upstream 4fda287f — kept. e204440e caps `days` at `capabilities.max_historical_days` before the window is built; the chunking sits after the cap and tiles the capped window. Upstream's tests moved to `mocker` and gained a cap test; the fork's chunked versions were kept and the cap test re-written against the chain (FORK DIVERGENCE as before). #1964 removed `log_structured`, so the cancel branch, `sync_cancel_service.py` and `memory_guard.py` now log through `get_logger`. #1972 maps domain exceptions in global handlers; the cancel route still raises HTTPException itself.
- retire_when:               Upstream chunks historical syncs at the task level (marker: more than one `sync_vendor_data` message per `start_historical_sync` call) AND exposes a cancel endpoint for pull-provider runs.

---
