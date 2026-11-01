# Session scale: fixtures, pagination and the cold-start budget

Baseline: AnnoVibe 0.8.144, 622 real sessions / 71 project directories, largest
file 51 MB. The sidebar used to request and render every session of a project in
one go; at 1000 sessions that is both a cold-start and a DOM cost.

## Fixture

```bash
PI_CODING_AGENT_DIR=/tmp/ui-test npx next start -p 31234 &
scripts/ui-fixture.sh --many 1000     # 1000 sessions across 5 cwds (200 each)
```

Each synthetic session is a minimal legal JSONL: `session` header,
`model_change`, one user message. File mtimes are backdated so the named fixture
session stays on the first page. `cwd-a` gets every fifth session so the paging
smoke has a project with >50 rows.

## Benchmark

```bash
npm run build
node scripts/bench-sessions.mjs --agent-dir /tmp/ui-test --cwd /tmp/ui-test/cwd-a --cold
node scripts/bench-sessions.mjs --agent-dir /tmp/ui-test --cwd /tmp/ui-test/cwd-a --limit 50
```

The script starts its own production server (port 31298) against the given
agent dir, removes `session-projections` with `--cold`, then measures the first
request (cold) and 5 warm requests.

### Results (2026-10-26, linux/x64 container, Node v22.22.0, 1000-session fixture)

| Scenario | p50 | p95 | Notes |
|---|---|---|---|
| cold (projections removed, 201 sessions in cwd) | 760 ms | 760 ms | **n=1** (first request after a fresh scan; includes the global index manifest), so this is a point sample, not a distribution |
| warm (same cwd) | 17 ms | 24 ms | projection cache hit |
| cold, 1000 sessions in **one** cwd (worst case) | 872 ms | 872 ms | **not reproducible with the current fixture** (it always spreads 5 ways); kept as the measured ceiling before the spread |

Target: cold p95 ≤ 800 ms, warm p95 ≤ 200 ms. The warm distribution is well
inside the target; cold has only one sample (760 ms) because the benchmark
cannot restart the server per cold run without multiplying runtime. The
single-cwd worst case was 9% over and is the known ceiling of the synchronous
scan. There was no pre-pagination measurement, so no before/after delta is
claimed.

`GET /api/sessions` response size for a 201-session page at `limit=50` (add `--limit 50` to the
benchmark) is ~17 KB
(vs ~350 KB for all 1000), which is the browser-side win.

## API

`GET /api/sessions?cwd=…&limit=50&offset=0`

- `limit` is optional. **Without it the legacy full list is returned** (old
  clients keep working); `limit` is clamped to 1000.
- Response adds `total`, `hasMore`, `offset`, `limit`.
- Pagination slices the cached full snapshot, so the per-cwd cache stays one
  entry and a page request cannot poison a full request.
- `fingerprint=1` probes are unchanged.

`lib/session-reader.ts` always returns the full sorted list; the route slices it.
Paging inside the reader would risk installing a page into the per-cwd cache as
if it were the complete snapshot.

## Sidebar

- Each project loads `limit=50` (previously everything).
- `Load more (N remaining)` grows the page by 50 and refetches; the button
  disappears when `hasMore` is false.
- Switching projects resets that project's page to 50.
- The existing client-side tree truncation (`Show N more` for >10 roots) is
  independent and unchanged.
- The `session-index/events` invalidation path is untouched: a refetch uses the
  same revision + current limit.

## Smoke

```bash
scripts/ui-fixture.sh                 && npm run smoke:ui   # 45 checks
scripts/ui-fixture.sh --many 300      && UI_SMOKE_MANY=1 npm run smoke:ui  # 48 checks
```

CI runs both (the paged run uses its own agent dir and port 31235 so it cannot
inherit the first run's agent state).

## When to consider a virtual list

Only if one of these holds after a fresh measurement:

- warm p95 > 500 ms with ≤300 rows loaded, or
- a project regularly needs >500 rows visible at once, or
- the cold index manifest exceeds 800 ms with 1000+ sessions.

Until then the page size + existing tree truncation keeps the DOM small without
a new dependency.
