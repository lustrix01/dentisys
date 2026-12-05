---
name: dentisys-ui-demo
description: Real-app Before/After UI demo and design review workflow for DentiSys in Antigravity. Use for any visible UI change (layout, wording, spacing, colors, modals, controls) before committing.
---

# DentiSys UI Demo & Design Review (Antigravity)

Owner standing rule: **never** build hand-written HTML/CSS mockups. Every UI demo uses real screenshots of the running DentiSys app (same route, same mocked or live data, same viewports).

## 1. Before editing UI
1. Read `docs/frontend.md` ("Page patterns", "Filters, search and list actions", "Phone blocks") and `AGENTS.md` ("Interface consistency").
2. Copy the existing standard part and its exact classes (`Modal`, `Card`, `Tabs`, `ListToolbar`, `ExportMenu`, `SortableHeader`). Do not invent a second look for an existing job or add new stacked full-width cards above content.
3. Check `spec.md` UI-001 casing when wording changes: titles and labels Title Case; buttons and messages sentence case; no ALL CAPS typed in code.
4. **Theme & placement parity:** Match the role's existing accent palette (emerald/clinical for Faculty, blue for Student/Secretary, slate/neutral for read-only/pending), match sibling button heights/radii in the same card, and keep mobile (393 px) header/banner chrome minimal so primary content stays visible above the fold.

## 2. Capture real Before vs. After screenshots
1. Delegate screenshot capture to a `swarm` worker on `gemini-4-neon-low` (no edits to tracked repo files).
2. Capture **Before** from a temporary detached git worktree **outside the repo** at `<artifactDir>/scratch/tmp-before-<sha>` (with a junction to `frontend/node_modules`, cleaned up via `cmd /c rmdir` + `git worktree remove --force`), and **After** from the current tree — keeping the main working tree untouched so `scripts/check-postgres.ps1` can run and stamp in parallel. When a captured flow mutates data (open draft, send, approve, discard), shoot read-only states first and reset the fixture/database state between Before and After runs so a Before write does not corrupt what After starts from.
3. Inside Windows sandbox, start Vite and run Playwright inside the **same** Node command so `127.0.0.1` is reachable. Write one batched Node capture script per tree (all scenes, viewports, and light/dark themes in one run): set `page.setDefaultTimeout(10000)`, cap `networkidle` at `2500` ms (`.catch(() => {})`), and match Superadmin sign-in `waitForURL` against `/\/(2fa\/verify|superadmin\/overview)/` (never `/superadmin/`, which matches `/superadmin/sign-in`).
4. Capture **Desktop 1920** (`1920x947` or `1280x800` for modals) and **iPhone 393** (`393x852`, `deviceScaleFactor: 2`) in **light and dark mode** whenever styling/colors change. Use focused 1:1 viewport or element crops (`fullPage: false` / clip), never tall `fullPage: true` 320–393 px strips. Log exact bounding-box pixel measurements for any overlap/clipping fix.
5. Have the `gemini-4-neon-low` demo worker open every captured PNG via `read_file` to verify none are blank, broken, clipped, or misaligned; coordinator opens only the 4–6 highest-risk PNGs (iPhone 393, modals, primary After screens) before showing the Owner.

## 3. Standalone clickable HTML demo (never `.md` image carousels)
Owner standing rule: never present screenshots in a `.md` artifact (images are not viewable there). Always build one self-contained `<artifactDir>/<demo-name>.html` with all real-app PNGs embedded inline (`data:image/png;base64,...`), interactive **Side by Side / Before Only / After Only** toggles, a clickable zoom lightbox (`←`/`→`/`Esc`), verified metrics (`scrollWidth <= innerWidth`, bounding boxes), Design Review checklist, and any proposed `SPEC-001` line. Smoke-test the generated `.html` in Playwright (`0` JS/console errors, `loaded === total`, `0` overflow, toggle + lightbox working) and inspect the rendered smoke PNG before sending the `file:///` link.

- **Side-by-side flow video ("Synchronized Divergence", Owner ruling 2026-12-05):** When a change inserts/removes a step, hands off between modals, or changes a flow, branch, loading/error state, or interactive behaviour that a single frame cannot show, replace the screenshot pair with a synced side-by-side video (`before.webm` from the prior commit's detached worktree, `after.webm` from the working tree). Both sides start on the same screen with the trigger click synced at frame zero, a visible cursor with click ring, headers showing flow state + live step pills, the shorter side freezing dimmed, a 2.5 s end hold, loop, Pause/Play, Replay, and scrubber; fake any mutating final POST so no data changes. Smoke-test the player HTML in Playwright (`0` console errors, both videos `readyState >= 1` and `videoWidth > 0`, `0` overflow) and inspect the rendered smoke PNG. Reference player/recorder: `.claude/skills/feature/assets/flow-video/`.

Title the HTML page with the matching label (`Stage 1 Options Demo`, `Stage 2 Final Demo`, or `Route C Small Change`) and include the `Design Review` verdict (`Pass` only with zero Blocker/High findings).

## 4. Commit trailer
For commits touching `frontend/src/**/*.tsx` or `.css` outside tests, include:
`Demo: none - HTML alternative reviewed and approved by Owner (<demo-filename.html>)`
