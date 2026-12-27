# Current iteration

- Request: `experience/requests/chess-candidate-trainer-branching.json`; CLI/CI pointer: `experience/current.json`.
- Baseline: production commit `5232dbc66a129522f6a6be4249b86aed4f48b39a` (accepted PR #79), currently served at https://analytics-games-service.vercel.app. Free both sides keeps live hints; the trainer is separate.
- The user rejected the original PR #81 trainer at `34573af9a13a60ac2049a2284097ab5f58ce624d`. The old request, approval and `qa-pr81-candidate-20261226` evidence are historical and do not approve the revised candidate or a production fallback.
- Branch: `majorissuerep/discus`, draft PR #81. Vercel creates protected Preview builds only from the feature work; no merge, auto-merge, protection change, alias change or production deployment. Keep the same optimized candidate on loopback with an isolated database for manual QA.
- Owner: `chess_trainer_worker` (Orca task `task_fe83a21bc84e`); independent readiness/candidate reviewer: `chess_trainer_independent_review`. The user owns required manual GUI QA before any separate production authorization.
- Intent: rank 1–10 moves immediately by interacting with the unchanged board; adjust the real background engine and budget through 30 seconds; Evaluate reveals an immutable blind grade; exploration edits feed a FIFO position queue. Only the active nonterminal position starts work. See the revised request for exact denominators and coverage.
- Checks: `npm run experience:contracts`, `npm run experience:gate -- request`, `npm run check`, and Playwright `chess-candidate-trainer`, `chess-current-position`, `application-design` and full required PR CI. Retain the exact checked build identity, viewport sequences, independent review and deployment evidence with the PR.
- Prior current-position cancellation contract and QA receipts are retained on their matching baseline source and PR #79 QA tags. This file does not certify candidate or deployed acceptance.
