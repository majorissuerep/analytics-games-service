# PR #81 – Chess Candidate Trainer test evidence

**Testing only.** Candidate `34573af9a13a60ac2049a2284097ab5f58ce624d`, tree `75a018e2d18d6945b6602f5851e3acf1c514c524`. This tag contains evidence only, not application source or a release. The [candidate gate receipt](promotion.json) approves the exact testing build; it does not approve a merge, deploy, or hosted behavior. Production remains at `5232dbc66a129522f6a6be4249b86aed4f48b39a`.

- [Frozen report](report.json), SHA-256 `c3ef68f4dd5cf537548d9844798b4bab90da820edc316420f320ac25cf5a8643`
- [Unchanged independent candidate review](candidate-review.json), SHA-256 `56e6bb350964fbd36ca32549e3a69eb2eb316dfc7598201869e18df56be34e09`
- [Promotion gate receipt](promotion.json), SHA-256 `ebe7fd43b3f60302a4302a1e185407d218d018573f8968d0e32206f74957c51c`
- [Evidence index](evidence-index.tsv) and [manual GUI QA](manual-qa.md)
- [Download exact evidence archive](candidate.tar.gz), SHA-256 `9c7db1cfeb9a63ccf1354666546b280e9bee74ac3665120f3bc49959b7801098`. Extract at the application repository root to restore the original `experience-evidence/candidate-34573af/` paths. It contains the exact images, sidecars, ordered sequences, and command logs used by the review/gate.

[Required CI](https://github.com/majorissuerep/analytics-games-service/actions/runs/52013357719) passed on the first attempt (262 unit tests and 104 Playwright checks). The synthetic merge checkout `ec134897d582e2543536f017fe7b26ad5f1bb9d8` has the same tree. [Download its CI logs, captures, and video](https://github.com/majorissuerep/analytics-games-service/actions/runs/52013357719/artifacts/17938152208), SHA-256 `4e848ee22530cb865882823dd46d4b3c5c9f835cb44a3c08236d3869bbbe2732` (expires January 25, 2027).

The [immutable Vercel Preview](https://analytics-games-service-n9wwgjo8v-romansukachv-6291s-projects.vercel.app/) uses normal SSO. Vercel metadata identifies the revision, but hosted identity, real engine, streaming, and cancellation still require authorized testing. The matching optimized real-engine build is available on the QA workstation only at `http://127.0.0.1:3134/`. User manual GUI QA remains required. The reviewer recorded a non-blocking polish item: retain visible keyboard focus after adding a candidate at narrow sizes.
