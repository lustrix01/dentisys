# Project rules

Rules that a check enforces are not written here. Put project checks in `.aw/checks/`.

| Rule | Why it can't be a check |
|---|---|
| Temporary (until the Owner says the capstone paper is updated): every `feat`, `fix`, `refactor`, `perf`, or migration commit adds its row to `docs/paper-updates.md` in the same commit ("None" with reason when unaffected; workflow and docs-only commits exempt); at promote, the Done move sets Status to "On production <date>" (`docs/release-guide.md`). | Temporary post-defense policy requiring judgment on user impact and affected capstone paper parts. |
| Before calling canonical person/user identity sync or committing in any email-move or student-update transaction, update both students.bu_email and user_accounts.login_email so migration 005's commit-time email-match constraint holds for Student + Class Secretary accounts. | Transaction statement ordering across PHP service calls cannot be verified statically without running the full PostgreSQL integration suite. |
