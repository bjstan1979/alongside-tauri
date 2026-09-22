# Files

- [Historical Audit, Code Review & Bug Hunt Archive](historical-audit-context.md) - Evidence index for the fixed-defect trail (docs/code-audit-current.md, docs/audit-report.md, docs/code-review-2026-09.md), the repair-acceptance ledger that records which fixes are wired into regressions (docs/repair-acceptance-current.md), and the frozen one-shot bug-hunt scripts under docs/archive/ that depend on removed APIs and must not be run against current code.
- [Test Suite](test-suite.md) - Documents the layered test surface of alongside: pure-Node unit tests, Playwright regression scripts, the audit-fix isolation run, and the real-model E2E package, plus how they are wired into the npm test gate.
