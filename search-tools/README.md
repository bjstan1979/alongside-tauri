# Bundled search tools

Alongside executes local tools; it does not implement a direct Tavily HTTP transport.

- Tavily CLI: published 0.1.8 wheels from official PyPI (`https://pypi.org/project/tavily-cli/0.1.8/`); upstream `https://github.com/tavily-ai/tavily-cli`. Windows dependencies and hashes are pinned in windows-runtime.lock.json. Each wheel includes its upstream license metadata.
- Python: official Windows embeddable 3.13.15 x64, `https://www.python.org/downloads/release/python-31315/`. Archive contains LICENSE.txt and runtime DLLs. Bundled separately from the OS installation.
- AnySearch: skill 3.1.1 vendored from the installed AnySearch skill; official scripts unmodified and checked against SHA256SUMS.txt. Apache-2.0 LICENSE/NOTICE retained. Alongside-specific runtime.conf chooses the embedded Node runtime. No .env or credentials are distributed.

Build: `python3 scripts/prepare-search-runtime.py`, then `npm run desktop:package`. Downloads only happen at build time. Keys are configured in the app and injected into subprocess environment, never command arguments. AnySearch keeps its discovery/batch/extraction commands and the existing per-companion skill permission flow. It is not silently used as a fallback for Tavily or vice versa.
