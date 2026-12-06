# Backlog cleanup, 2026-12-06

Items removed from [PRODUCT_BACKLOG.md](../PRODUCT_BACKLOG.md) on 2026-12-06, with their full text as it stood and the reason. Links in the item text are relative to this folder.

## 9.19

Reason: Owner, 2026-12-06: already handled.

- **9.19** Production `devops` sudo password (Owner, 2026-11-17): it is still the original one from the emergency kit (an earlier `sudo passwd` changed root's password, not `devops`'s). Change it on the production server with `passwd` as `devops` (no `sudo`), then update the emergency kit.

## 9.20

Reason: Owner, 2026-12-06: already handled.

- **9.20** Face Registration on production (Owner, 2026-11-17): the Owner checks enrolment and biometric check-in with a real phone camera on bu-dentisys.com after the fixes for action frames the server rejected, uploads cut off by the 30 s browser limit, and error text that blamed lighting for every failure. Open: production Traefik uses its default request read timeout, so an upload slower than about 60 s is still cut off. Owner decision (2026-11-20): if the real-phone check shows slow uploads are being cut off, the Owner raises the production Traefik read timeout to 120 s on the production server (Claude never touches production).

## 9.21

Reason: Recheck 2026-12-06: both open tests passed 25 of 25 runs (8 workers, no retries); dfd_verification:43 also passed 130 runs on 2026-11-24. Owner closed it; a new flaky test gets its own item.

- **9.21** Flaky mocked browser tests (2026-11-17): with 8 workers and one local retry, a test that passes only on retry is reported as "flaky" and does not fail `check.ps1`. Each one hides a timing bug in the app or the test (the TimePicker re-sync race was a real app bug; the Secretary Excused test recorded the page's GET refresh as the request). Fix one, then remove it here; add any new flaky test the run reports. Open: `e2e/dfd_verification.spec.ts:43` (did not fail in 130 runs on 2026-11-24); `e2e/faculty.spec.ts:2754` (Grade Weights "Version 2" not visible within 5 s once in a full run on 2026-11-24, then 0 of 10 alone).

## 9.33

Reason: Recheck 2026-12-06: fixed in 6cd90ccd (school-year filter widened from xl:w-56 to xl:w-64, Reports.tsx:926).

- **9.33** Faculty Reports school-year select cuts off "(Current)" (found 2026-11-25 by `responsive-check`; screenshots on the [proof page](https://claude.ai/artifact/So5Cm2XgXaYnCGGdBTWEHu)): it reads "S.Y. 2026–2027 (Current" at Desktop 1920 and "(Curr" at 1440, light and dark. Cause: the box is `xl:w-56` (`frontend/src/pages/faculty/Reports.tsx:885`), leaving about 148 px for a label of about 160 px. Fix: widen it (for example `xl:w-60`); 1920 changes because it is broken there. `SchoolYearFilter` is not the fix: it is the dashboard control with its own label and values. `ui-fix-demo` Route C; about 15 minutes.

## 9.35

Reason: Recheck 2026-12-06: fixed; the remark and attendance pills have dark: pairs (Reports.tsx:908-913, 1422-1448).

- **9.35** Faculty Reports remark and attendance pills stay light-pastel in dark mode (found 2026-11-25 by `ui-review`, captured on class CLINIC-4A; [proof page](https://claude.ai/artifact/So5Cm2XgXaYnCGGdBTWEHu)): `Reports.tsx:864–872` (remarks) and `1305–1309` (attendance status) set `bg-*-100 text-*-700` with no `dark:` pair, and no global style overrides them. Fix: the `dark:` pairs the Retention Monitoring status chips use; check light and dark. About 20 minutes.

## 12.6

Reason: Owner, 2026-12-06: the screens may already be formal enough; removed from the backlog and kept here as a backup.

- **12.6** UI formality pass (Owner, 2026-11-16): make every screen clean, polished and formal: remove messiness, inconsistencies and unnecessary elements, and bring each page part to one standard look. Starts like the other items: a contract listing the screens and rules, the Owner's rulings, then Before/After demos from the real app. Owner decisions (2026-11-20): one role per batch, in the order Dean, Faculty, Secretary, Student, Superadmin, each with one Before/After demo for the Owner's approval, then a commit. The checklist per screen is only: (1) every page part matches its "Page patterns" standard (`docs/frontend.md`); (2) text follows the spec's casing and wording rules; (3) no decorative extras (emoji, playful wording, extra colours or gradients); (4) no duplicate controls or leftover placeholder text; (5) consistent spacing. Anything missing or broken that the pass finds becomes its own backlog item, not part of the batch. No batch in the days before the capstone defense; unfinished roles carry over.

## 12.7

Reason: Owner, 2026-12-06: replaced by 15.1 (Associate Dean takes class management).

- **12.7** Optional (Owner, 2026-11-19): Superadmin full class management: create, edit, archive and restore class sections from the Superadmin Classes page, on top of P1's view and Change Faculty. Today only Faculty do these (CLS-001, CLS-003), so it needs a spec change, a contract and `/grill-me` (~4–6 days). Not scheduled: stays unscheduled until after the capstone defense (Owner, 2026-11-20).

## 13.4

Reason: Owner, 2026-12-06: not necessary.

- **13.4** Optional (Owner, 2026-11-25: face enrolment and check-in work, so they are not changed for speed unless the Owner reopens this). Speed: measured 2026-11-18 on demo 071c84f (`benchmarks/results/20261117-180637-demo-071c84f.json`): pages p95 0.08 s (1 user) to 2.3 s (50 users), sign-in 0.39 s, face check-in server time 0.5 / 1.0 / 1.5 s for 1 / 2 / 4 students, no errors. Owner (2026-11-20): the evaluators found face enrolment and face attendance check-in slow, and the Owner agrees they are. Next: one joint session (~20 min): the Owner does a face enrolment and a check-in on the demo with a real phone while Claude reads the server's per-step timings (camera capture, upload, server), since `scripts/benchmark.ps1` times only the server side of check-in and not enrolment; scope the optimisation from those numbers. The benchmark fingerprint's row counts read 0 (script bug, timings unaffected).

## 13.10

Reason: Owner, 2026-12-06: unrelated to this repository (the paper is outside it).

- **13.10** Paper objectives against the system: the paper says Retention Monitoring "projects retention risk through rules-based risk assessment", but UI-003 retired risk levels and projection; the Midterm Watchlist is the remaining rules-based check. Owner decision (2026-11-20): change the paper's wording to describe the Midterm Watchlist and the remedial rules; the system does not bring back risk projection. The paper is outside this repository. ISO/IEC 25010 is the study's evaluation, supported by 13.1 and 13.4. Report: [paper objective 1.2](user-evaluation-2026-11.md#paper-objective-quoted-by-the-client) · [Analysis](user-evaluation-2026-11.md#1310-paper-objectives).

## 13.11

Reason: Owner, 2026-12-06: the Past Sessions tab is enough (newest first, counts per session, From-To filter, revoked switch, opens the roll call).

- **13.11** Past sessions on their own page instead of the Sessions dialog's Past Sessions tab (13.6). Owner (2026-11-20): a class will likely have many sessions, and a dialog is too small to review them. Needs a contract (where the page lives, its columns, sorting and filters, how it opens a roll call), a `ui-fix-demo` Stage 1 demo and a UI-005 spec change.
