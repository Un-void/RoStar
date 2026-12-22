# RoStar — Smart Roster Management System

RoStar is a monthly roster planning app for operations teams that run client work
across multiple pods, brands and processes. It takes the messy part — who works
when, who's off, which process is short-staffed, and what happens when someone
calls in sick — and turns it into a deterministic, explainable workflow:
**generate → validate → publish → simulate changes safely.**

It's built as two packages: a React + Vite frontend and an Express + MongoDB REST
API. All the scheduling brain lives in the backend services, so the UI stays thin
and the rules are testable.

> **Honest status:** built, 87 automated tests passing, production build verified,
> walked through in Chromium at tablet and desktop widths, and deployed at
> **[rostar.onrender.com](https://rostar.onrender.com/)** (Render free web
> service + MongoDB Atlas M0). The free instance sleeps after ~15 minutes idle,
> so the first load afterwards can take 30–60 seconds.

**Live app:** [https://rostar.onrender.com/](https://rostar.onrender.com/)  
**Repository:** [github.com/Un-void/RoStar](https://github.com/Un-void/RoStar)

---

## Contents

- [Demo accounts](#demo-accounts-from-seed-env-defaults)
- [What you get (the 12 modules)](#what-you-get-the-12-modules)
- [A short tour to try](#a-short-tour-to-try)
- [Approach note](#approach-note)
- [How it works under the hood](#how-it-works-under-the-hood)
- [Tell us how you think — the 8 questions](#tell-us-how-you-think--the-8-questions)
- [Assumptions I made](#assumptions-i-made)
- [Submitting](#submitting)
- [Docs](#docs)

---

### Demo accounts (from seed env defaults)

| Role | Email | Password | Scope |
| --- | --- | --- | --- |
| Manager | `manager@pvn.demo` | `Manager@123` | Whole organisation |
| Pod lead — Alpha | `lead.alpha@pvn.demo` | `PodLead@123` | Alpha pod only |
| Pod lead — Bravo | `lead.bravo@pvn.demo` | `PodLead@123` | Bravo pod only |
| Pod lead — Charlie | `lead.charlie@pvn.demo` | `PodLead@123` | Charlie pod only |
| Pod lead — Delta | `lead.delta@pvn.demo` | `PodLead@123` | Delta pod only |

The seeded emails and passwords come from `SEED_MANAGER_EMAIL`,
`SEED_MANAGER_PASSWORD` and `SEED_LEAD_PASSWORD`. The login page also has
one-click fill buttons for the three most useful demo accounts. An empty
database is seeded automatically when the server starts (`SEED_ON_EMPTY`,
enabled by default outside tests), and missing configured demo accounts are
recreated on boot (`SEED_REPAIR_ACCOUNTS`, existing passwords untouched). Set
those variables to `false` to disable these behaviors and run `npm run seed`
explicitly.

---

## What you get (the 12 modules)

| Module | What's in it |
| --- | --- |
| **Overview** | Live organisation/pod snapshot for the selected month and day: active employees, roster coverage & status, pending leave, open critical conflicts, comp-off balance; day-snapshot donut; workload by pod; leave by type; coverage trend; processes needing attention; staffing by brand; approved leave list; recent activity (manager). |
| **Roster** | Month workspace with version selector and five views: **Calendar** (employees grouped by pod × month grid, clickable day cells), **By employee**, **By process**, **By day**, and **Issues & suggestions**. Editing a cell opens a day editor (working/process, weekly off, unassigned, leave, holiday, note, remove entries) that immediately revalidates. Generate/regenerate draft, Validate, Publish, Export CSV, acknowledge/reopen conflicts, raise/accept/reject suggestions, engine notes. |
| **Coverage Intelligence** | Process × day coverage heatmap with clickable cells showing who is counted and any cell conflicts; brand coverage; open conflict list with severity/type filters, explanations and suggestions; manager acknowledge. |
| **Scenario Simulator** *(manager only)* | What-if simulation across 8 change types, saved scenarios list, impact cards (coverage before/after, unmet shifts, assignments moved, new critical/warnings, resolved, affected people), tabs for Assignments / Status changes / Coverage deltas / Conflicts / Unmet requirements, recommendations with backup candidates. **Apply as new draft** or **Discard** — never mutates an existing roster. |
| **Employees** | Directory filtered by search/pod/status/brand/process; create/edit (skills, weekly off days, capacity, preferences, pod-lead flag); drawer with overview, allocations, leave and date-specific availability overrides; deactivate (soft) with roster revalidation. |
| **Pods** | Pod cards with lead, member count, brands; detail drawer; create/edit; assign lead; deactivation blocked while active employees remain. |
| **Brands** | Brand cards/table; resource model (single/multi), priority, operating days, closed-on-public-holidays, coverage notes; detail drawer; deactivate with roster revalidation. |
| **Processes** | Process list with brand, shift window, default minimum staffing + day-specific overrides, workload units, required skills, calendar; detail drawer; create/edit/deactivate. |
| **Resource Allocation** | Employee ↔ brand ↔ process allocations with workload units, effective dates, primary flag; add/edit/remove (manager) with immediate roster revalidation. |
| **Leave Management** | Leave requests (create, **impact preview**, approve, reject, cancel), comp-off ledger (manager create/consume on approved Comp Off leave), public holidays (global/brand/process scope). |
| **Reports** | Monthly summary (roster snapshot, version history, process coverage, full employee utilisation, leave summary) scoped by pod for pod leads; CSV exports (roster, coverage, leaves, employees); **Audit trail** (manager) with filters and before/after JSON. |
| **Settings** | Operating rules (organisation name, timezone, capacity, workday units, weekly offs, max consecutive days, fairness tolerance, policy switches) with post-save revalidation report; **User accounts** (manager: create/edit, manager vs pod lead, pod scope, enable/disable, password reset); account card + sign out. |

Pod leads get the same app minus the manager-only bits: the simulator
disappears, and everything they see — dashboard, roster, coverage, employees,
allocations, leave, reports — is filtered to their pod on the server.

---

## A short tour to try

1. Sign in as **manager**.
2. **Overview** — skim the live stats, day snapshot and charts.
3. **Roster** — open the current month (published) and click a cell: it's
   read-only. Switch to next month's draft, click a working cell and
   change/remove an entry; critical/warning counts and coverage update at once.
   Try editing a published roster through the API — it refuses with 409.
   Validate, then Publish on a draft.
4. **Leave Management** — click **Impact** on a pending request to preview the
   assignments that would be lost and the suggested backups. Approve as manager
   to see any critical conflicts the decision opens up.
5. **Scenario Simulator** — pick the published roster → *Leave request* →
   EMP-005 Pooja Bhatt on 21 Dec → **Run simulation**. Coverage dips, unmet
   shifts appear, backups are recommended, and the base roster is untouched.
   Try **Apply as new draft** or **Discard**.
6. **Coverage Intelligence** — click heatmap cells, inspect a conflict, and
   acknowledge one as manager.
7. **Employees / Pods / Brands / Processes / Resource Allocation** — add a
   person or tweak a calendar; open rosters revalidate.
8. **Reports** — view the monthly summary, download a CSV, expand an audit row.
9. **Settings** — change a guardrail or create a pod-lead account.
10. Sign out and sign in as `lead.alpha@pvn.demo`: the simulator is gone, the
    whole app is scoped to Alpha, and manager-only calls return 403 even when
    called directly.

---

## Approach note

RoStar is a two-package app — React + Vite on the front, Express + MongoDB on
the back — with one deliberate rule: **all scheduling, validation, coverage and
simulation logic lives in `server/src/services/**`**. Controllers just parse
requests and call services; React components only render what the API returns.

The engine is a deterministic, constraint-first scheduler. It expands client
calendars into required shifts, plans coverage-safe weekly offs before assigning
work, then fills shifts in most-constrained-first order using a transparent
score (monthly load, today's load, repeated processes, preferences) with
`empId` as the final tie-break. There is no randomness and no wall-clock input,
so the same inputs always produce the same roster. If a shift can't be filled
without breaking a hard constraint, it isn't forced — it becomes an explained
conflict with backup suggestions.

More detail: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) and
[`docs/SCHEDULING.md`](docs/SCHEDULING.md).

---

## How it works under the hood

### Stack

- **Frontend:** React 18 + Vite (plain JavaScript), React Router, Lucide icons,
  hand-written dark CSS design system, hand-built SVG/CSS charts. No UI kit,
  chart library, state manager or CSS framework.
- **Backend:** Node 20+ / Express REST API, layered
  `routes → controllers → services → models`, MongoDB via Mongoose, JWT auth in
  an httpOnly cookie (+ Bearer fallback), bcrypt password hashes, server-side
  role and pod-scope enforcement.
- **Tests:** Vitest + Supertest against a real MongoDB test database.

### Project layout

```
client/  React + Vite SPA (auth context, month/toast context, useFetch, UI primitives, SVG charts)
server/  Express API: routes → controllers → services → Mongoose models
docs/    ARCHITECTURE, SCHEDULING, TESTING, DEPLOYMENT, PLAN, WALKTHROUGH
```

- **All scheduling, validation, coverage and simulation logic lives in
  `server/src/services/**`.** Controllers are thin; React components contain no
  scheduling math.
- **Audit:** every operational mutation writes an `AuditLog` entry via
  `services/audit.service.js`.
- **Dates:** all roster dates are `YYYY-MM-DD` (months `YYYY-MM`) calendar
  strings with UTC-free day math.
- **Sessions:** JWT (`12h` default) in the httpOnly `rostar_session` cookie
  (`SameSite=Lax`, `Secure` in production), `Authorization: Bearer` fallback,
  bcrypt hashes, login rate limit 30 attempts/15 min, user reloaded from DB on
  every request so disabling an account takes effect immediately.
- **Pod-lead scope:** enforced in backend middleware/services (403 for
  manager-only endpoints, query filters for every scoped resource, 403 when a
  pod lead asks for another pod's data). Frontend hiding is cosmetic only.

---

## Tell us how you think — the 8 questions

### 1. How did you model employees, brands, processes, pods, and their relationships?

Short version: separate MongoDB collections linked by references, with a join
collection where the relationship needs extra data of its own.

### 2. How does your system generate a roster and determine whether it satisfies the required constraints?

The manager picks a month and hits **Generate draft** (`POST /api/rosters/generate`).
Behind that call, `roster.service` drives the engine:

1. **Load the context** — active employees, allocations valid on each date,
   brand and process calendars, public holidays, approved leave, availability
   overrides and the operating rules.
2. **Expand requirements** — for every date and every active process, if the
   brand calendar is open, the process calendar is open and no holiday applies,
   the process needs `minStaffing` (or the `minStaffingByDay` override) people.
3. **Plan weekly offs first** — one off per full ISO week inside the month, on
   the employee's preferred weekday if that's safe, otherwise a fallback day
   that doesn't drop any requirement they can cover below headcount. If no safe
   day exists, the off is skipped, an engine note is recorded and validation
   raises `weekly_off_gap`.
4. **Fill the open shifts** — most-constrained requirement first (fewest
   eligible candidates), then by date and process code. For each shift, only
   employees who pass *every* hard check are considered; the best score wins
   (`monthlyUnits + 0.5 × todayUnits + 1.5 × sameProcessCount − 6 ×
   preferredProcess`), with `empId` as the tie-break.
5. **Try a limited reassignment** — if a shift is still empty, the engine may
   pull an eligible employee off another process where they're surplus that
   day, as long as nothing else breaks.
6. **Write entries** — one `RosterEntry` per employee per day: `working` (with
   brand, process, units), `weekly_off`, `leave`, `holiday` or `unassigned`.
7. **Validate and measure coverage** — `validation.service` scans the saved
   entries and context for critical, warning and info conflicts;
   `coverage.service` counts required vs filled shifts per process/day. The
   summary (`coveragePct`, `requiredShifts`, `filledShifts`, `critical`,
   `warnings`, `unsatisfied`) is stored on the `Roster`.

A roster counts as satisfying the constraints when every required shift is
covered by eligible people, no critical conflicts remain, and warnings have
been reviewed. If shifts remain unfilled, they show up as unsatisfied slots and
critical conflicts rather than disappearing. Publishing refuses while critical
conflicts exist when `blockPublishOnCritical` is on. The seeded months both
come out at 100% (991/991 and 931/931) with zero critical conflicts.

### 3. How did you handle the difference between single-resource brands and brands with multiple employees?

There isn't a separate "single-resource scheduler" — it falls out of how
allocations are set up. `Brand.resourceModel` is mostly a label for the UI and
reporting; the engine just looks at who is allocated.

The manager controls the pattern entirely in **Resource Allocation** — adding,
removing or moving an allocation revalidates open rosters immediately.

### 4. What happens when an employee manages all processes for a brand but is unavailable on a required working day?

Say Saffron Thread's only owner asks for leave on a working day, or the manager
records an availability override for them:

- **Leave request** — before anyone approves it, **Impact** shows what would
  happen: assignments removed, gaps created, affected dates/processes and
  suggested backups. When it's approved, comp-off is consumed if it's a Comp Off
  leave, affected month rosters are revalidated on the spot, and the approval
  returns any open critical conflicts touching that window.
- **What the manager sees** — a critical `coverage_gap` (or `no_coverage` if
  it drops to zero) on the affected process/day, with the requirement, who is
  counted, a plain-English explanation and a suggestion listing eligible
  backups with free capacity. Because the person is also on leave, validation
  flags `leave_conflict` for any day they were still assigned. The roster was
  not silently rewritten — the old assignment is now a visible problem.
- **How it gets fixed** — the manager picks the fix, and the app helps with each:
  1. **Simulator** — run the same leave/unavailability as a what-if on the base
     roster. It rebuilds only the affected dates, shows the coverage delta, new
     conflicts and recommendations ("Add a backup resource for CS" + named
     candidates), and **Apply as new draft** creates a fresh validated draft
     version while leaving the original roster untouched.
  2. **Manual edit** — in a draft, open the day cell, remove the old entry and
     assign an eligible backup, save, and the whole roster revalidates.
  3. **Change the setup** — add an allocation for a cross-skilled peer (which
     revalidates open rosters), or adjust minimum staffing if the requirement
     itself was wrong.
  4. **Can't be fixed?** — the gap stays critical and publishing is blocked
     under the default policy, so it can't be quietly ignored.

### 5. How does your system handle conflicting requirements or insufficient staffing?

By splitting hard constraints from soft preferences, and never letting the soft
side override the hard side.

- **Hard constraints** — active employee, not on leave, available that day,
  valid active allocation for that process on that date, has every required
  skill when `requireSkillMatch` is on, daily workload capacity not exceeded, no
  overlapping shift or duplicate process/day, not on a planned weekly off.
  These are checked before a candidate is even scored.
- **Soft preferences** — even monthly workload, not stacking too much on one
  day, preferred processes, familiar processes. These only affect the candidate
  score, so they break ties among valid choices and never create an invalid one.
- **If nothing feasible exists** — the shift is left unsatisfied and recorded as
  a critical conflict (`no_coverage` or `coverage_gap`) with the requirement,
  the assigned vs required count, a human explanation and a backup suggestion.
  The engine never invents an invalid assignment to make the number look good.
- **Severity decides what happens next** — critical conflicts block publishing
  (when the policy switch is on), warnings need a human look, info is advisory.
  Every conflict carries a stable key so acknowledging one as manager survives
  later revalidations; acknowledging doesn't hide the coverage numbers, it just
  records that a human has seen it.
- **Tools to resolve** — the simulator lets you test a what-if before
  committing, backup recommendations name eligible peers with free capacity,
  the leave impact preview shows the damage before approval, and manual day
  edits in a draft revalidate immediately.

### 6. Which parts of the process did you automate, and which did you leave under human control? Why?

**Automated (the math and the bookkeeping):**

- Expanding brand/process calendars and holidays into required shifts.
- Planning coverage-safe weekly offs and filling shifts deterministically with
  a fairness score.
- Detecting and deduplicating conflicts, computing coverage and summary stats.
- Revalidating affected rosters whenever leave, availability, allocations,
  calendars, rules or a manual edit changes something.
- Leave impact preview, what-if rebuilds with recommendations, and creating a
  new validated draft when a simulation is applied.
- CSV exports and audit logging of every mutation.

**Left to a human (decisions with consequences for people and clients):**

- Approving, rejecting or cancelling leave.
- Editing a day by hand and choosing which backup takes over.
- Deciding who is allocated to which brand/process, and the operating rules and
  guardrails.
- Publishing a roster, acknowledging conflicts, and applying or discarding a
  simulation.
- Creating/editing users, pods, brands, processes and holidays.

The mechanical parts — coverage arithmetic, fairness, spotting
every gap consistently — are where humans make mistakes and where a computer is
both faster and more honest. The judgement calls — approving someone's leave,
telling a client who will cover their account, publishing a schedule people
will rely on — need context the data doesn't have and a person accountable for
the call. I also chose a deterministic, explainable scheduler over an opaque AI
one for the same reason: when a manager asks "why is this shift uncovered?", the
app can point at the exact hard constraint that blocked each candidate.

### 7. If the company doubled its team and brand count, what would you change about your solution?

At 64 people and 36 brands, nothing structural needs to change — org setup is
all data and the seeded 32-person month generates in a single request without
breaking a sweat. If it kept growing (hundreds of people, hundreds of brands),
this is what I'd change, in order:

- **Move generation and simulation off the request cycle.**
- **Cache or partition the month context.**
- **Keep list endpoints paginated and watch the heavy reads.**
- **Make coverage/conflict storage wider or chunked if months get huge.**
- **Add real load tests and browser E2E to CI.**
- **Only then consider a stronger optimiser.**

The pod-scoping model already scales organisationally: each pod lead only ever
queries their own pod, and manager views stay organisation-wide.

### 8. If you had one additional week to work on this, what would you improve first?

1. **End-to-end browser tests + CI.** There are 83 server tests and 4 client
   helper tests, but the browser walkthrough was manual. A checked-in
   Playwright suite and a GitHub Actions workflow (tests + build on every push)
   would protect the important flows first.
2. **Month-boundary weekly offs.** Weekly-off entitlement is currently planned
   inside full 7-day weeks contained in the month, so the first/last partial
   weeks are left to the neighbouring month's roster. I'd add carry-over so
   edge weeks are handled explicitly.
3. **One-click fixes from suggestions.** Backup candidates are listed, but the
   manager still applies them via the simulator or a manual edit. A "assign
   this backup" action on the suggestion itself would save clicks.
4. **Pod-lead approval flow and publish notifications**, plus native Excel
   export, if the team wanted them.

---

## Assumptions I made

- Scheduling is day-level, not shift-slot-level. Capacity is measured in
  workload units per day — default 8 units per person per day and 4 units per
  process assignment, both editable in Settings for part-time or heavier roles.
- Weekly-off entitlement is `minWeeklyOffs` (default 1) per full ISO week
  inside the month; partial weeks at month edges belong to the neighbouring
  month's roster, and validation uses the same rule.
- One published roster per month is current. Regenerating after publication
  creates a new version rather than editing history, and publishing a newer
  version archives the older published one.
- Leave is whole-day and inclusive (`YYYY-MM-DD` → `YYYY-MM-DD`). There's no
  half-day leave; approving a Comp Off leave consumes one available comp-off
  credit.
- A brand's operating calendar and an employee's working schedule are separate
  things: a brand being open doesn't mean a specific person works that day (and
  vice versa — a person can be available on a day their brand is closed).
- The engine only assigns people who have an active allocation for that
  process on that date; backup suggestions come from the same eligible pool
  (allocated, skilled, active, free capacity).
- Organisation-wide default policies (skill match required, block publish on
  critical, allow multiple processes per day) are on in the seed but exposed as
  switches in Settings.
- All names, brands, emails and credentials in the seed are fictional demo
  data; real deployments override the credentials via environment variables.
- Single-origin deployment is the default target (Express serves the built SPA
  and API together), with split-origin supported through `VITE_API_URL` and
  `CLIENT_URL`.

---

## Submitting

What the brief asks for, and where this repo stands:

| Submission item | Status |
| --- | --- |
| GitHub repository (source, README, setup, `.env.example`) | [github.com/Un-void/RoStar](https://github.com/Un-void/RoStar) |
| Working application URL | **[https://rostar.onrender.com/](https://rostar.onrender.com/)** — Render free web service + MongoDB Atlas M0. Sign in as `manager@pvn.demo / Manager@123` or `lead.alpha@pvn.demo / PodLead@123`. First load after idle can take 30–60 s while the free instance wakes up. |
| Demo video (3–5 min: roster generation, different brand schedules, conflict detection, handling a change) | [RoStar_Demo.mp4 — Google Drive](https://drive.google.com/file/d/12cWY4ytLaHZ4gsysS3e7BvHfNlP8Bx08/view?usp=sharing) |
| Approach note | [Approach note](#approach-note) above (plus the 8 answers). |
| LinkedIn profile | [Pavan Wagh — LinkedIn](https://www.linkedin.com/in/pavan-wagh-0bb420329/) |

---

## Docs

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — packages, layering, data model, auth, API table, frontend, seed.
- [`docs/SCHEDULING.md`](docs/SCHEDULING.md) — context, calendars, scheduler, validation, coverage, lifecycle, simulation, leave impact.
- [`docs/TESTING.md`](docs/TESTING.md) — test suites, scenario coverage, manual browser verification log, limitations.
- [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) — environment variables, local setup, MongoDB Atlas, single/split-origin deployment, checklist.
- [`docs/WALKTHROUGH.md`](docs/WALKTHROUGH.md) — 4-minute demo script (plus a 60-second version).
- [`docs/PLAN.md`](docs/PLAN.md) — build plan and milestone status.
- [`AGENTS.md`](AGENTS.md) — repository rules for contributors.
