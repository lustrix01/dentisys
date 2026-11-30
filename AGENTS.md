# DentiSys Repository Rules

These rules apply to everyone who changes this repository — people working by hand and AI coding assistants alike. No particular editor, assistant, or tool is required; the only tooling needed is Docker Desktop, PowerShell, Node.js, and Git.

## Stack and safety

- DentiSys runs locally through Docker Compose only. Do not add XAMPP, native PHP, native MySQL/MariaDB, or `local.php` runtime paths.
- Keep the stack small: React/Vite, plain PHP with Composer dependencies, PostgreSQL, the private biometric sidecar (Python/Flask), Mailpit, and optional development-only pgAdmin.
- Do not delete or reuse a persisted database volume without explicit approval. Schema changes are additive, ordered migrations.
- Current sign-in is password plus optional authenticator-app 2FA with recovery codes. Do not reintroduce email-code 2FA.
- Google Sign-In alongside password authentication, Google-assisted registration, facial biometrics (research prototype), image publishing, and the VPS demonstration deployment (DEL-001) are approved; check `spec.md` and the code for what is implemented before assuming something is future work.
- Preserve existing routes, styles, assets, localStorage keys, roles, and workflows unless the task requires a behavior change.
- Keep secrets out of version control. Docker Compose reads local values from root `.env`; backend runtime configuration comes from container environment variables.
- Avoid unrelated refactors and formatting churn. The approved deployment is the demo and production VPS setup (DEL-001) in `spec.md` (image registry, Traefik, Watchtower) plus the private-LAN single server; do not add other deployment targets, CI/CD, or cloud services without approval.

## Product specification

- `spec.md` is the authoritative source for approved DentiSys product behavior and durable product decisions.
- Before planning or implementing work that affects specified behavior, read the relevant sections of `spec.md` and preserve unaffected rules. Read only the sections relevant to the task.
- Do not modify, remove, reinterpret, supersede, or add authoritative specification decisions without explicit Owner approval. A conflicting request does not itself authorize changing `spec.md`.
- Stop and surface conflicts to the Owner. You may propose an exact specification amendment but must not apply it before approval.
- If uncertainty could affect product behavior, requirements, scope, or `spec.md`, do not guess. Ask the Owner.
- After the Owner resolves the uncertainty, record any durable product decision or guardrail in `spec.md`, with explicit Owner approval before modifying the specification.

## Implementation simplicity

- Prefer the simplest targeted implementation that satisfies the current approved requirement and reuse existing project patterns.
- Do not add abstractions, generic frameworks, helper systems, services, architectural layers, speculative extensibility, or solutions for hypothetical future requirements unless the current task requires them.
- Do not refactor, split, reorganize, or rewrite working code merely because it is large or theoretically cleaner. Add dependencies only for a concrete current need; “future-proofing” alone is not scope justification.
- Keep validation proportional to the files, subsystem, and behavior changed. Treat active runtime files and current documentation as authoritative; inspect archived or historical material (`docs/archive/`, old handoffs) only when the task requires it.

## Regression prevention

- Do not introduce regressions in existing functionality, data integrity, security, permissions, API contracts, calculations, routes, workflows, or desktop/mobile behavior unless the Owner explicitly approves the specific regression in advance. Approval to add, refactor, or transfer a feature does not itself permit regressions.
- Compare changes against the working baseline and preserve existing capabilities and safeguards. If a proposed change requires degraded or removed behavior, explain the exact impact and obtain explicit Owner approval before implementing it; existing specification change-control rules still apply.
- Any unapproved regression introduced by the change blocks completion, commit, merge, and push. Fix it or obtain explicit Owner approval for that specific exception. Never conceal regressions or weaken meaningful tests to make checks pass.

## Interface consistency

- Build new pages and tabs from the app's existing page parts; do not design them from scratch. Start from the nearest existing page that does the same kind of job and copy its parts: page wrapper, notice banner, header or toolbar, tab bar, filter bar, cards, tables, dialogs and empty states. `docs/frontend.md` "Page patterns" names the standard for each part and the file to copy it from.
- One look per job. Do not add a second look for a part that already has a standard for that job, such as a new tab-bar style.
- A better look is allowed. When a new look makes a page clearer or easier to use, propose it with a demo next to the current standard, on real pages. Once the Owner approves it, it becomes the standard for that job: update "Page patterns", and either change the existing pages in the same work or list them in the product backlog. Two looks for one job never stay by accident.
- Where "Page patterns" has no standard for a part yet, copy the nearest page that does the same job and name that page in the change description.
- Misalignment found in existing pages goes in the product backlog; do not fix it on the side. Changing an existing screen's look is its own approved change.
- The description of a visible change lists each part with the page or component it copies, and marks anything new with the reason.

## Working together

- Start each feature with a stable contract: agree on fields, errors, and examples before implementation.
- When work is split between contributors, assign each file to exactly one owner for that piece of work, and settle overlaps before editing.
- **Functional work** — backend and frontend behavior, event handlers, API clients/routes/types, state, validation, calculations, authentication, persistence, roles/permissions, business logic, authoritative business wording, functional accessibility, and the tests for them — stays with the functional owner.
- **Presentation-only work** — visual JSX/CSS, layout, styles, presentational labels, contrast, and other non-authoritative visual polish — must not change anything in the functional list above. A presentation contributor who finds a needed functional change reports it instead of making it.
- Keep one person responsible for the shared disposable test environment at a time. Reuse a running stack when safe and avoid unnecessary rebuilds; never delete the development database or volume. Use the separate disposable integration project for destructive validation.

## Documentation

- Current-reference docs (README.md, everything in `docs/` outside `docs/archive/`, `spec.md`, the `.env` examples and the scripts' help text) describe the system as it is now. A change that alters behaviour, setup, env vars, scripts or screens updates the affected current-reference docs in the same commit, and the change is not done until they match. Edit them in place; no "as of", "Update:" or other dated add-ons.
- Dated records (handoffs, merge notes, reviews, audits, changelogs, proposals) go straight to `docs/archive/` and are never edited afterwards, except to fix links.
- This applies to every contributor. When merging someone else's work, missing doc updates are a merge finding, fixed in the merge commit.
- `./scripts/check.ps1` enforces part of this: its documentation contract fails on an env var the code reads that no `.env` example documents, on a broken link in a current doc, and on a dated file outside `docs/archive/`.

## Validation

- While iterating, run syntax/type checks and focused tests for changed behavior. Verify fixture correctness with a cheap check before expensive suites. If a check fails, isolate a minimal reproducer and classify the failure as infrastructure, fixture, or product before rerunning a broad gate.
- Batch coherent work before the aggregate gates. Review one frozen batch once; after fixes, rerun the focused checks and only the evidence the fixes invalidated; do not repeat unchanged passing checks.
- Documentation or instruction changes: run `git diff --check` and the documentation contract in `./scripts/check.ps1`.
- Ordinary frontend or backend runtime changes: use targeted checks while iterating, then run `./scripts/check.ps1` before handoff. Do not repeat checks already included in that script.
- Dockerfiles, dependency locks, or Compose build changes: run `docker compose config --quiet` and build the affected service. Database, authentication, runtime-integration-sensitive, milestone, or final changes also require `./scripts/check-postgres.ps1`.
- `./scripts/publish-images.ps1` publishes only a commit whose exact files passed `./scripts/check.ps1`, plus `./scripts/check-postgres.ps1` when backend, database, sidecar, Docker or `e2e/live` files changed since its last pass. Both scripts record a pass in `.git/dentisys-pass/` (see `scripts/test-stamp.ps1`). Usual path: run the gates on the final uncommitted files (no stray untracked files, since the stamp hashes the working tree), fix any failure, then commit exactly those files.
- Run `./scripts/migrate.ps1` only when applying or verifying migrations against an existing development database, and `./scripts/smoke.ps1` only when checking a running stack.
- For integration closeout, fast-forward the exact tested tree and carry its validation evidence forward. Do not drop meaningful assertions, conceal failures, or skip a required final gate. Actual defects block closeout; hypothetical improvements go to the backlog.
