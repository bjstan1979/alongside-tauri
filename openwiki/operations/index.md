# Files

- [Build & Run — esbuild, npm scripts, ports, tokens, pre-commit hook](build-and-run.md) - How `npm run build` produces alongside-pm.js + alongside-pm.css (esbuild IIFE, JSX, asset hashing, BlockNote style.css alias swap to src/bn/empty.css) and alongside-md.js via src/entry-md.js, both consumed by alongside-notes.html; how `npm start` launches alongside-bridge.js on default 0.0.0.0:8787 (overridable via env vars and the CLI argv); and how scripts/githooks/pre-commit gates changes on build + node --test unit tests before commits.
- [Security Model](security-model.md)
- [Dependency Lock & Upgrade Policy](upgrade-policy.md) - Why every dependency is pinned to an exact version, the two-layer upstream risk alongside → BlockNote 0.x → tiptap v3, the npm test gate that is the only upgrade approval, and the contractVersion=2 member list that defines the host↔island breaking-change contract.
