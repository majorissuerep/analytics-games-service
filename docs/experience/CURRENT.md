# Current iteration

- Request: `experience/requests/chess-candidate-trainer.json`; CLI/CI pointer: `experience/current.json`.
- Baseline: production commit `5232dbc66a129522f6a6be4249b86aed4f48b39a` (accepted PR #79), currently served at https://analytics-games-service.vercel.app. Free both sides gives live hints and has no blind ranking or session distribution.
- Branch: `majorissuerep/discus`. Testing only: Vercel creates protected Preview builds from feature commits; no write, merge, alias change or deploy to production. The coordinator has requested a loopback-only production-build instance of the same commit as an SSO fallback.
- Owner: `chess_trainer_worker` (Orca task `task_fbc43e7ac3c2`); independent readiness/candidate reviewer: `chess_trainer_independent_review`. The user owns required manual GUI QA before any separate production authorization.
- Intent: keep the XP window and existing Free both sides flow. Distinct Candidate trainer mode uses a blind ordered list in Chess's existing details pane, fixed Stockfish 18 root scoring and a separate session view. See the request for exact metrics and test coverage.
- Checks: `npm run experience:contracts`, `npm run experience:gate -- request`, `npm run check`, and Playwright `chess-candidate-trainer`, `chess-current-position`, `application-design` and full required PR CI. Retain the exact checked build identity, viewport sequences, independent review and deployment evidence with the PR.
- Prior current-position cancellation contract and QA receipts are retained on their matching baseline source and PR #79 QA tags. This file does not certify candidate or deployed acceptance.
