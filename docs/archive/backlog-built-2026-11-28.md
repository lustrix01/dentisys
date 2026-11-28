# Backlog items built on 2026-11-28

Full text of 9.32 as it stood in the [product backlog](../PRODUCT_BACKLOG.md) when it was built on `lighthal9-polish-tables` (`2a1f3daf`), awaiting promotion on the demo. Implemented behaviour: [features.md](../features.md) and [spec.md](../../spec.md).

- **9.32** Midterm advisory menu after Publish (found 2026-11-24; fails on the demo, same code as production): `e2e/live/grade-submission.spec.ts:154` fails because after Publish the class refresh unmounts the `Midterm advisory` menu while it is being reopened (`frontend/src/components/GradeSubmissionBanner.tsx` around line 309, `setMidterm(null)` on `refreshToken`). It blocks the `check-postgres` pass. Bug routine: the live test already reproduces it.
