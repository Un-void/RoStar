# Testing and Verification

## Automated tests

### Server — `npm test` (root) / `npx vitest run` (in `server/`)

- **Runner:** Vitest 2.1 (`globals: true`, `server/vitest.config.js`) with
  **Supertest** against the Express app and a **real MongoDB test database**
  (`MONGODB_URI_TEST` or `roster_intelligence_test`). `beforeAll` drops and
  force-seeds the test database with `NODE_ENV=test`; `afterAll` drops it and
  disconnects.
- **Result:** **83 / 83 tests passing** across 2 files (~25–30 s).

`server/tests/scheduler.test.js` — 27 pure engine/validation tests (no HTTP):

| Group | Scenarios covered |
| --- | --- |
| Scenario 1 — single-resource brand | Mon–Sat requirements, single owner covers all operating days, Sundays off, determinism (identical inputs → identical output), owner on leave → unsatisfied + critical, backup used/suggested. |
| Scenario 2 — multi-resource shared process | Exactly `required` people per day, no double counting, one weekly off per employee per week without losing coverage, balanced load, scaling when staffing exceeds the pool. |
| Scenario 3 — one employee, several processes | No duplicate process/day, daily capacity respected, capacity blocks reported, single-process-per-day rule, overlapping shift windows ignored. |
| Scenario 4 — Sundays and holidays | 7-day brand coverage, offs on preferred day, coverage protected over offs for a lone worker, closed-on-holiday brands unstaffed and marked `holiday`, open-on-holiday brands staffed, day-specific `minStaffingByDay` overrides. |
| Scenario 5 — cross-brand work | Combined units against one daily capacity (8 vs 4 unit limits), per-date capacity/availability changes isolated to those dates. |
| Scenario 6 — validation of tampered rosters | Clean roster passes; flags leave conflict, duplicate, capacity exceeded, missing allocation, skill mismatch, calendar conflict and inactive employee; catches approved leave/unavailable overrides on manual rows. |
| Scenario 7 — simulation inputs | Re-scheduling only affected dates keeps other dates intact; mid-month rebuild balances weekly offs already taken earlier in the month. |

`server/tests/api.test.js` — 56 integration tests over the HTTP API:

- **Auth & session security (9):** health endpoint, public `/auth/session`
  probe returning 200 `{ user: null }` when signed out, 401 on every protected
  area, generic invalid-credential error + failed-login audit, input
  requirement, cookie login with env-seeded credentials, missing demo-account
  repair without password overwrite, Bearer fallback, logout invalidates cookie.
- **Role restrictions & pod-lead scoping (10):** pod-lead identity; 403 on every
  manager-only endpoint; read rules but cannot change them; employees, pods,
  allocations filtered to own pod; roster detail scoped and cross-pod filter
  rejected; coverage limited to pod-allocated processes; reports/leaves/comp-offs
  scoped; pod lead leave forced to pending; pod lead suggestions only for own pod.
- **Org CRUD (8):** employee create/validate/update/soft-deactivate, duplicate
  e-mail, invalid ids; pod create/duplicate/refuse closing staffed pod; brand +
  process validation; allocation validation/duplicates/capacity; allocation
  create/list/remove with `syncEmployeeAllocations` + audit; brand calendar
  update triggers revalidation of open rosters; deactivation.
- **Roster lifecycle (6):** generate validated 100%-coverage roster; reject
  invalid manual assignments; revalidate after manual edit and restore clean;
  delete entry falls back to unassigned + flags gap; publish archives older
  published version and becomes immutable (409); refuses publish with critical
  conflicts and regenerates a new draft version.
- **Leave & comp-off (7):** impact preview for a single-resource owner;
  overlapping request and duplicate approval blocked; approve applies impact and
  returns critical conflicts; reject/cancel audited; date/employee validation;
  comp-off balance enforcement; cancelling approved Comp Off returns credit.
- **Scenario simulator (7):** Pooja leave diagnostic (2 assignments removed, 0
  added, 2 gaps, 2 new critical conflicts, coverage 100→99.8%); no mutation of
  rosters/entries/leaves/employees during simulation; shared process absorbs an
  absence with no loss; list strips heavy payloads, detail returns full result;
  input validation; apply creates a new validated draft version; capacity apply
  vs discard leaves base data intact.
- **Coverage, reports, settings & supporting modules (9):** dashboard stats and
  pod-lead dashboard scoping (processes, coverage, staffing); coverage report +
  conflict acknowledgement; report summary; CSV exports (roster/coverage/leaves/
  employees); audit trail with filters; operating rule read/validation and
  revalidation of open rosters; user account management (manager/pod-lead,
  password hashing, cannot deactivate self); public holiday scope validation;
  availability overrides.

### Client — `npm run test:client` / `npx vitest run` (in `client/`)

- **Result:** 4 / 4 tests passing (`client/src/utils/format.test.js`) covering
  UTC-free date parsing/formatting, month shifting, `monthDatesList`, and
  `daysInMonth`/`isDate`/`isMonth` helpers used by every calendar view.
- `npm run build` (Vite production build) completes cleanly: ~1600 modules,
  `dist/index.html` + one CSS bundle (~49 kB) + one JS bundle (~486 kB, ~128 kB
  gzip).

## Manual browser verification performed

Verified in the built-in Chromium browser against the production build served
by Express on `http://localhost:4000` (seed data, `NODE_ENV=development`):

- **Login** as manager (`manager@pvn.demo`) via the demo credential button;
  login page renders split hero + demo account cards; initial `/api/auth/me`
  401 before login is the expected unauthenticated probe.
- **Manager walkthrough (all 12 modules):** every route (`/`, `/roster`,
  `/employees`, `/pods`, `/brands`, `/processes`, `/allocations`, `/leave`,
  `/coverage`, `/simulator`, `/reports`, `/settings`) rendered with its real
  title, data and no error state.
  - Roster (Jan 2027 draft): 992 employee-day cells (31 days × 32 employees),
    statuses WO/LV/HL and process chips rendered, view tabs, filters, version
    panel (100%, 931/931, 0 critical) and actions (Validate / Publish / Export)
    visible; **cell click opened the Day Editor modal** with existing entries,
    status/process/note fields and Save/Remove actions; December 2026 (published
    v1) opened **read-only** (`Read-only roster`, no Save/Remove).
  - Coverage: 1,116 heatmap cells (965 adequate, 151 closed); clicking a cell
    opened the cell detail modal with assigned employee rows.
  - Simulator: created a **Leave request** for Pooja Bhatt (EMP-005) on
    2026-12-21; result showed 100% → 99.8% coverage, 0 → 2 unmet shifts,
    2 assignments removed / 0 added, 2 new critical, and two backup
    recommendations; **Discard** succeeded (`Scenario discarded. No roster was
    changed.`, status `Discarded` in the scenario list and an audit row
    `simulation.discard`). A bug where create returned `scenario.id` instead of
    the Mongo `_id` (causing `Invalid _id` on discard) was found and fixed;
    re-tested successfully.
  - Reports: Monthly summary rendered snapshot/version/coverage/utilisation/
    leave tables and 5 stat cards; **Roster CSV** export downloaded (`Roster CSV
    downloaded.`); Audit trail tab listed mutations, expanded a row to show the
    `AFTER` JSON block.
  - Settings: Operating rules form loaded all 7 numeric/organisational values +
    3 policy switches; **User accounts** listed the 5 seeded users and the
    Create user modal opened with the expected fields.
  - Leave: requests table listed seeded requests; **Impact** modal opened with
    impact stats and the published-roster warning.
- **Pod lead walkthrough** (`lead.alpha@pvn.demo`): sidebar and nav show
  11 modules (no Scenario Simulator), user chip reads `Pod Lead · Alpha`,
  Overview hero is scoped to the Alpha pod. A defect was found here — the pod
  lead's dashboard coverage showed 36.7% (342/931) because requirements were
  computed organisation-wide while entries were pod-scoped. Fixed in
  `dashboard.service.js` (coverage context now filtered to pod-allocated
  processes) and locked with new assertions in `api.test.js`; after reload the
  pod lead Overview showed **100%, 342/342 shifts covered, 0 gaps, 7 brands,
  14 processes**. No network requests ≥400 after reload; no React runtime errors.

### Visual / responsive checks

- Browser viewport was 800×600 CSS px (dpr 2): captured full screenshots of the
  pod-lead Overview and the open off-canvas navigation drawer (11 links, role
  footer `Pod Lead Access · Scoped to Alpha`) — layout, charts, stat cards and
  drawer render correctly at tablet width.
- Desktop layout was rendered at 1440×1090 via a same-origin iframe inside the
  same browser session and captured: sidebar visible with all 12 modules, Topbar
  month navigator, Roster planner header/version panel/stat strip/filters and
  the 31-day calendar grid with pod groupings all lay out correctly.
- The 480px phone breakpoint and additional browsers (Firefox/Safari) were not
  exercised visually; the CSS breakpoints exist but are unverified beyond the
  800px check. See *Limitations* below.

## Known limitations of verification

- No E2E browser-automation suite is checked in; the browser walkthrough above
  was performed manually with the agent browser tools, not as repeatable CI
  tests.
- Visual verification covered 800px (tablet) and 1440px (desktop) widths only,
  not physical phones or other browsers.
- The CSV export download was confirmed by the client success toast and the API
  tests validate CSV responses and headers; the saved file contents were not
  re-opened in a spreadsheet.
- No deployment was performed, so no live-environment smoke test exists.
