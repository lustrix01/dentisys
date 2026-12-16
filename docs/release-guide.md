# Release guide: from approved change to production

The checklist for shipping a change. It covers who does each step, the exact commands, and what to do when something fails.
Server setup itself is in [deploy-from-scratch.md](deploy-from-scratch.md). The rules behind this guide are in `spec.md` DEL-001. Server requirements are in [hosting-requirements.md](hosting-requirements.md).

## Where work happens: localhost → demo → production

| Place | Address | Used for |
|---|---|---|
| Localhost | `http://localhost:5173` (Docker stack on the PC) | Building new features and changing existing ones. Code changes show up here immediately. |
| Demo | `https://demo.bu-dentisys.com` (`DEMO_BASE_URL` in `~\.dentisys\demo.env`) | Testing the finished, pushed version live in the cloud, with fictional data, to catch defects before production. The Owner and Claude approve it here. |
| Production | `https://bu-dentisys.com` | A public test site: invited users try DentiSYS there, but it is not used for real attendance, grades or retention. It only receives versions approved on the demo. |

Nothing is edited directly on the demo or production. They only receive versions that came through localhost. Colleagues work up to pushing their own branch; only the Owner's PC merges, publishes images and operates the demo.

## Who does what

| | Demo | Production |
|---|---|---|
| Server | Demo VPS, operated by Claude | Production VPS, Owner only |
| Images | `ghcr.io/light505/dentisys-{web,frontend,biometric}:demo`, built by Claude | `dentisys-*-prod:prod`, copied by the Owner from the tested demo images, never rebuilt |
| Registry login on the PC | Bot account `lighthal-dev` (writes demo images only) | Owner's token, typed at a prompt, never stored |
| Settings file (outside the repo) | `~\.dentisys\demo.env` | `~\.dentisys\prod.env` |

Claude never runs `promote-prod.ps1` and never touches the production server, its keys or the `-prod` images.

## Running these scripts on Windows

A plain PowerShell window can refuse an unsigned `.ps1` with "... is not digitally signed". Run repository scripts with the execution policy bypassed for that one process:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\scripts\<script>.ps1 <arguments>
```

`pwsh` is PowerShell 7; `powershell` (Windows PowerShell 5.1) accepts the same switches. Claude Code's own PowerShell tool already adds this bypass, so Claude-run steps need no change — only a command you type in your own terminal does.

## Branches and batched promotion

Work happens on a branch made from the base `lighthal9-responsive` (backlog work: `lighthal9-backlog`). Several items can sit on it, each committed after its checks and the Owner's approval.

1. **Ask before every push.** Claude never pushes on its own; it proposes a push by asking, and the Owner's "push" is the answer. The Owner may want to batch several items into one push, or land a fix in the same push.
2. **"Push" means steps 2–7 below without stopping:** update the docs the push affects, push the working branch, publish that sha to the demo, test it there, report. The report ends with one question: merge into `lighthal9-responsive`, or keep working? "Push only" means step 2 alone.
3. **Merge** (Owner's OK): fast-forward `lighthal9-responsive` to the tested sha. Then the question is: promote to production (recommended), or keep working on the branch?
4. **Promote** (Owner, step 9): Claude gives the exact command for the tested sha and the Owner runs it from a checkout of that sha. One promote carries every earlier unpromoted item and runs their migrations in order.

Promote only a sha that is on `lighthal9-responsive` and running on the demo: merge first, never promote and merge afterwards. Promotions are batched: the Owner promotes when enough items are done, or when the next feature needs something live on production first. A promotion that has not happened yet never holds back the next item, a commit or a push on the working branch. `lighthal9-responsive` is also fast-forwarded, with the Owner's OK, before a colleague starts new work, so they branch from the latest tested state.

## The release, step by step

| # | Step | Who | Command or action |
|---|---|---|---|
| 1 | Agree the change, build it, update the current-reference docs it affects, run the checks. **Docs updated?** Every changed behaviour, setup step, env var, script or screen is described as it is now in README, `docs/`, `spec.md` and `.env.example`. | Claude, Owner approves | `.\scripts\check.ps1` (its docs contract fails on an env var missing from `.env.example`, a broken docs link, or a dated file outside `docs/archive/`) |
| 2 | Update the docs the push affects, then push | Claude, when the Owner says "push" | Take the item list from `.\scripts\release-items.ps1` (ids from the commits since the last promote, each with its backlog section and `features.md` line; `-Changelog` prints a changelog skeleton), never from a handoff or memory. Commit this `docs(backlog)` before the gates run on the push, so one `check.ps1` pass covers it. Before `git push`, commit `docs(backlog)`: each item in the push that the demo does not run yet moves to "On the demo, awaiting promotion" in `docs/PRODUCT_BACKLOG.md` (its full text to a `docs/archive/backlog-built-<date>.md` record) and is marked the same in `docs/roadmap.md`; check that README, `docs/features.md` and `spec.md` describe each item. After the Owner reports a promote (step 9), Claude moves those items to Done the same way, on `lighthal9-responsive` (see "After a promote" below). |
| 3 | Publish the demo images | Claude | `.\scripts\publish-images.ps1 -Tag demo`. It prints the 12-character sha. Unchanged services since the last published commit are retagged registry-side (`docker buildx imagetools create`) and changed services build in parallel; pass `-RebuildAll` to force full rebuilds or `-DryRun` to preview the plan. It refuses a commit whose files have not passed `check.ps1` (doc-only follow-ups may pass `check.ps1 -DocsOnly` to carry forward a prior `check.ps1` pass, plus `check-postgres.ps1` when server-side files changed); Usual path: run the gates on the final uncommitted files (no stray untracked files), fix any failure, then commit exactly those files. It also refuses a dirty working tree: when the Owner has uncommitted work, publish from `git worktree add --detach <path> <sha>` instead of setting that work aside. `-Force` overrides the checks with a warning and is used only with the Owner's OK. |
| 4 | Database migrations (only if the release adds them: `git diff <last release sha>..<sha> -- database` is not empty) | Claude | `.\scripts\demo-vps.ps1 migrate`. It backs up the database first. Watchtower alone is not enough. |
| 5 | Wait until the demo runs the new version | Claude | `.\scripts\demo-vps.ps1 wait-deploy <sha>`. It waits up to 15 minutes for every container to run that sha and be healthy. |
| 6 | Test the demo | Claude | `.\scripts\demo-test.ps1` signs in as each role through the tunnel on the `DEMO_LOCAL_PORT` port of `demo.env` (`http://localhost:<DEMO_LOCAL_PORT>`), plus any checks specific to the feature. |
| 7 | Report | Claude → Owner | Pass/fail in chat with the tested sha (a bug fix reads "fixed on demo, not yet on production"), ending with the question: merge into `lighthal9-responsive`, or keep working? The change doc is updated only when the Owner asks. |
| 8 | Merge or keep working | Owner, then Claude | The Owner opens the demo at its address and answers. On "merge", Claude fast-forwards `lighthal9-responsive` to the tested sha and asks: promote (recommended), or keep working? On "promote", Claude gives the exact command: `pwsh -NoProfile -ExecutionPolicy Bypass -File .\scripts\promote-prod.ps1 -Sha <sha>`. |
| 9 | Promote to production | **Owner** | See below. |
| 10 | Check production | **Owner** | `pwsh -NoProfile -ExecutionPolicy Bypass -File .\scripts\demo-test.ps1 -Prod`, about 2 minutes. See below. |

### Step 9: promote to production (Owner)

Use the sha from Claude's demo report (the version tested on the demo), not simply the newest commit. To look one up: `git rev-parse --short=12 HEAD`. A sha with no published demo images is refused before anything changes.

```powershell
git checkout <approved sha>
pwsh -NoProfile -ExecutionPolicy Bypass -File .\scripts\promote-prod.ps1 -Sha <approved sha> -DryRun
pwsh -NoProfile -ExecutionPolicy Bypass -File .\scripts\promote-prod.ps1 -Sha <approved sha>
git checkout -   # back to the branch you were on
```

- `promote-prod.ps1` needs HEAD to equal the sha you promote; the `git checkout` above does that.
- `-DryRun` changes nothing. It checks that the commit, a clean working tree and the three demo images exist, then prints the plan.
- The real run asks for:
  - your GitHub token (`write:packages`);
  - the production SSH key passphrase;
  - the production sudo password.
  
  These prompts are expected.
- Order:
  1. Database backup and migrations on production.
  2. Copy of the exact demo images to `-prod:prod`, with no rebuild.
  3. Fingerprint (digest) check.
  4. Wait until production runs the new version.

  Promotion never recalculates saved grades (spec UI-003). Grades update when Faculty next save scores or weights.
  
  The last line reads `Production now runs sha-<sha>`.
- A failure before step 2 leaves production untouched. Fix the cause the message names and rerun.

### Step 10: check production (Owner)

The local demo-test cannot see production, so the Owner runs the same read-only sign-in check against it after each promote:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\scripts\demo-test.ps1 -Prod
```

It reads `~\.dentisys\prod-test.env` (yours only: `PROD_BASE_URL` and an email and password for each role's test account), signs in as each role, and checks the audit chain over SSH with your `prod.env` settings. Claude has no access to either file.

### A site without an Associate Dean

New servers create the Associate Dean during setup (`provision-vps.ps1`), so this manual step is only for an existing site without an Associate Dean (spec SYS-001, README B5a). When a release brings the Associate Dean role (migration `068_superadmin_role.sql`) to an existing site that has no Associate Dean yet, the Dean loses the setup and account pages at once, so create the Associate Dean right after the new version runs:

- Demo: Claude, right after step 5, runs `account-admin.php create-associate-dean` (or `bootstrap-leadership`, with `create-superadmin` kept as an alias) in the demo's web container through `.\scripts\demo-vps.ps1 run` (pipe `YES` to it), with the demo Associate Dean address from `~/.dentisys/demo.env`.
- Production: the Owner, right after step 9, runs the same command on the production server with the college's Associate Dean address. The link goes to that address; the Associate Dean sets the password and, at the first sign-in (at `/login`), sets up 2FA.

### After a promote

The Done move records what production runs, so it is written on the base branch, never only on the working branch. When the Owner reports "promoted" (with the step 10 check passed), Claude checks out `lighthal9-responsive` and says so, commits the Done move there as `docs(backlog)` (backlog, roadmap, archive record, and the Status of each promoted row in [paper updates](paper-updates.md)) and pushes it: the Owner's "promoted" is the OK for this one docs-only push. Then Claude checks out the working branch again, says so, and brings it up to the base: a fast-forward when it has no commits of its own, otherwise it asks first. A docs-only commit on the base needs no demo images and changes nothing on production; the next promote still uses a sha that is on the base and running on the demo.

### Rolling back

To go back to the previous version, promote the previous approved sha the same way (step 9). Database migrations only ever add, so older code runs on the newer database. Keep the sha of the last good release from Claude's report. A batched promote rolls back to the last promoted sha, so every migration in the batch, not only the newest, must keep working with that sha's images.

### Notes for Claude's steps

- `demo-vps.ps1` sends its commands base64-encoded. Run it from the PowerShell tool when an argument holds a `/tmp` or other `/…` path: Git Bash rewrites those into Windows paths.
- The demo firewall blocks SSH after 6 connections in 30 seconds (`ufw limit`). Batch remote commands into one call.
- After `upload-vps.ps1 -Deploy` recreates Traefik on the demo, the test entrance answers 502 until it is restarted: `.\scripts\demo-vps.ps1 run "cd /opt/dentisys && sudo docker compose -p dentisys-tunnel --env-file /opt/dentisys/.env -f docker-compose.demo-tunnel.yml restart"`.
- Compose changes reach a server only through `upload-vps.ps1`; `promote-prod.ps1` ships images only.

## Things the Owner renews or keeps safe

| Item | Where | When |
|---|---|---|
| `lighthal-dev` publishing token (`write:packages`) | Docker on this PC: `docker login ghcr.io -u lighthal-dev` | Before it expires. Symptom: step 3 fails with "Push failed". |
| `lighthal-dev` read token used by the demo server | Demo VPS: rerun `provision-vps.ps1` with the same `-User` (it asks only for the sudo password and the GHCR token) | Before it expires. Symptom: step 5 fails with "cannot pull". |
| Owner read token used by the production server | Production VPS: rerun `provision-vps.ps1 -Production` the same way | Before it expires. Symptom: step 9 fails with "cannot pull". |
| Production SSH key | Has a passphrase; keep it off this PC between releases if you can | Always |

## Emails not arriving

Both servers send through a dedicated Gmail account with 2-Step Verification and an App Password (about 500 emails a day). If invitations stop arriving:
1. Faculty → **Email Management** shows each email as sent or failed.
2. Failed: the App Password was revoked, or the Gmail password or 2-Step Verification changed. Create a new App Password, put it in the `SMTP_PASS=` line of `/opt/dentisys/.env` on the server (`sudo nano /opt/dentisys/.env`; a rerun of `provision-vps.ps1` keeps the old value), then restart the stack: `cd /opt/dentisys && sudo docker compose --env-file .env -p dentisys -f docker-compose.web.yml -f docker-compose.database.yml -f docker-compose.vps.yml up -d`. Claude does this on the demo; the Owner on production.
3. Sent but not received: ask the person to check spam.

## A new release PC

What lives outside Git on this PC, and what to do if the PC is replaced (about an hour):

| Item | Where | On a new PC |
|---|---|---|
| Docker login of the bot `lighthal-dev` | Docker Desktop | `docker login ghcr.io -u lighthal-dev` with the publishing token |
| Demo settings and test passwords | `~\.dentisys\demo.env` (keys: `DEMO_SSH_HOST`, `DEMO_SSH_USER`, `DEMO_SSH_KEY`, `DEMO_SSH_PORT`, `DEMO_LOCAL_PORT`, `DEMO_REMOTE_PORT`, `DEMO_BASE_URL`, and one `DEMO_ROLE_EMAIL` / `DEMO_ROLE_PASSWORD` pair per role, ROLE = ADMIN, FACULTY, SECRETARY, STUDENT) | Copy it over, or recreate it as in *Setting up a new server* |
| Demo SSH key | `~\.ssh\` | Copy it over, or add a new key to the demo server's `devops` account |
| Production settings, key and test logins | `~\.dentisys\prod.env`, `prod-test.env`, the production key | Owner only: keep them backed up somewhere safe |

Then install Docker Desktop, Node.js and Git, clone the repository, and run `npm ci` in the repository and in `frontend/`.

## Setting up a new server

- **Production:** see "Production VPS" in [deploy-from-scratch.md](deploy-from-scratch.md). Promote the images first, then run `provision-vps.ps1 -Production` (it prompts for and creates the Associate Dean at setup), then create `~\.dentisys\prod.env`.
- **Demo:** `provision-vps.ps1` as in [deploy-from-scratch.md](deploy-from-scratch.md), using the bot's read token at the GHCR prompt (GHCR username stays `Light505`) and leaving `Associate Dean email` blank (the demo seed brings its own test Associate Dean). Then:
  1. Fill in `DEMO_SSH_*` in `~\.dentisys\demo.env`. Leave the `DEMO_*_EMAIL` and `DEMO_*_PASSWORD` lines empty.
  2. The Owner runs this once and types the sudo password. It gives `devops` password-free sudo on the **demo VPS only**:
     ```powershell
     ssh -t -i <demo key> -o IdentitiesOnly=yes -p 2202 devops@<demo ip> "printf '%s\n' 'devops ALL=(ALL:ALL) NOPASSWD: ALL' > /tmp/90-devops && sudo visudo -cf /tmp/90-devops && sudo install -m 0440 -o root -g root /tmp/90-devops /etc/sudoers.d/90-devops; rm -f /tmp/90-devops"
     ```
  3. Claude:
     - loads the fictional demo seed (`database/seeds/development-demo.sql`);
     - sets random passwords per role, saved in `demo.env`;
     - starts the test entrance (`docker-compose.demo-tunnel.yml`);
     - runs `.\scripts\demo-test.ps1`.
