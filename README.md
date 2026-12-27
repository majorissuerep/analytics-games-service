# PR #81 — Chess Candidate Trainer testing evidence

**Testing only.** The [promotion receipt](promotion.json) approves candidate `16769f2e447c3ef2f3d4140b0adaaae0271b714d`, tree `67c48a5de94aedf24a0c5f64135fc110fd3f3597`, against the exact optimized loopback. This tag contains evidence only, not application source or a release. Neither `6be3bc0` nor `aa31c8a` is a QA fallback. Production remains at `5232dbc66a129522f6a6be4249b86aed4f48b39a`.

- [Download the evidence archive](candidate.tar.gz), SHA-256 `4d51477ea7767173e4ece063ad0e513bca319a7e7253b253153c1e97333a7f89`. Extract at the repository root. The archive restores the paths named by the receipt and includes the viewport images, capture sidecars, ordered sequences and sanitized logs. It does not include browser traces or profiles.
- `experience-evidence/candidate-16769f2/report-public.json`, SHA-256 `d7d048272d3923d16382fe5eb6651712e0dd02cd9e6a50bf4822f613bf3ef0c7`.
- `experience-evidence/candidate-16769f2/candidate-review.json`, SHA-256 `bab29fdc69682ba057cad8374138044d27b9003d4013fd0412be972ab9fbf1e1`, unchanged from the independent reviewer. Both major recovery findings were resolved on this exact build.
- `experience-evidence/candidate-16769f2/promotion.json`, SHA-256 `27575d69e24e872e89c2bc8a441f9893d4c90bcf1071ac914881b50bc1ebb36c`.
- [Evidence index](evidence-index.tsv) and [manual GUI checklist](manual-qa.md).

[Required CI](https://github.com/majorissuerep/analytics-games-service/actions/runs/52098354760) passed on attempt 1 (266 unit tests, 107 browser checks). Checkout `c74a66851b1b33b88cedebe2d7d7091d3f4fdc50` has the candidate tree. The separate [CI artifact](https://github.com/majorissuerep/analytics-games-service/actions/runs/52098354760/artifacts/17971904051) has SHA-256 `719e6b4a4b703b6354f594e89e2cee1229012a44f0fb62e5e776980dccbf8524` and expires January 26, 2027.

Use the [immutable protected Preview](https://analytics-games-service-lccu60fqw-romansukachv-6291s-projects.vercel.app/) via normal Vercel SSO, or the matching [loopback build](http://127.0.0.1:3144/) on the QA workstation. Provider metadata and normal anonymous SSO redirects do not verify hosted identity, GUI, WASM, timing or cancellation. Hosted verification, deployed acceptance and owner manual GUI QA remain pending. No merge or production action is authorized.
