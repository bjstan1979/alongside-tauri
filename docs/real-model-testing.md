# Real-model test configuration

This policy applies only to manual/real E2E test loaders (`test/_tb.js` and consumers). It does not restrict product model choices, browser settings, stored model configuration, or embedding configuration.

- Canonical real acceptance model: `gpt-6.1-sol`.
- If base and key are present but model is omitted, the test loader defaults to `gpt-6.1-sol`.
- `glm-5.3-flash` is deprecated and rejected case-insensitively after trimming, from either JSON or environment/file variables. The real smoke must not be run against GLM.
- Other explicitly supplied models remain supported for portability.
- `ALONGSIDE_TEST_MODEL` JSON takes precedence over the three variables `ALONGSIDE_API_BASE`, `ALONGSIDE_API_KEY`, and `ALONGSIDE_MODEL`.
- If variables are absent, `~/.config/alongside/test.env` is read as non-shell `export NAME=value` lines. It must be mode `0600`; values and keys are never printed.
- The base must be an HTTP(S) URL without embedded credentials, query, or fragment (including empty `?`/`#` suffixes). Rejections never echo configuration values. The endpoint is selected by local configuration.

## ChatGPT OAuth via Codex

For a local default, put these two lines in the private `~/.config/alongside/test.env` file and remove API base, key and JSON overrides from that file.

```sh
export ALONGSIDE_TEST_PROVIDER=openai-oauth
export ALONGSIDE_MODEL=gpt-6.1-sol
```

Run `node test/e2e/real-companion-quality.js choice` to check three turns. Each output row should say `openai-oauth`. This uses ChatGPT quota. The test bridge loads `test/_codex-oauth.js` in its own process. It reads the current ChatGPT session from `$CODEX_HOME/auth.json` (default `~/.codex/auth.json`) on each request and sends the access token only to the fixed ChatGPT Codex Responses endpoint. The browser gets only the provider and model. Login and refresh stay with Codex. An expired session, missing file, or rate limit fails the request without switching to a paid API endpoint. The desktop app keeps its independent sign-in.

Explicit process-level JSON, provider or API credentials select a separate configuration and take priority over the file. To override for one run with an API, provide both base and key. The local OAuth setting never enables live calls for mock-only fixtures.

The real review smoke has a split capability contract: streamed `reasoning_content`/`reasoning` (or visible reasoning text) retains stop/reload reasoning assertions; GPT-6.1-sol hidden reasoning asserts the configured/requested model, visible answer delivery, stop/reload/complete lifecycle, and optional `completion_tokens_details.reasoning_tokens` metadata, without claiming a reasoning panel. The smoke records response headers synchronously and reads SSE bodies separately; it clicks Stop as soon as a visible answer appears while generation is still active. The full stopped assistant body, reasoning, and turn identity must remain unchanged during a quiet interval and across reload for both streamed and hidden reasoning. Capability metadata is recalculated after completion from available bodies and UI observations; hidden reasoning token metadata is optional.

Initial missing-draft HTTP responses are allowed only for the tracked bootstrap requests for the actual draft UID (or the exact initial session when the bootstrap lookup is session-based) before workspace initialization. The draft is saved before the first send; all later HTTP errors fail the smoke. This smoke requires `gpt-6.1-sol`.

Sanitized evidence and screenshots are retained in a separate `0700` temporary evidence directory (`evidence.json` is `0600`). The isolated process uses a `0077` umask so credential-bearing runtime files are created privately. The entire private `0700` runtime directory, including its saved model credentials and SQLite files, is removed after browser/server shutdown on success or failure. The final log reports the evidence path and whether runtime removal succeeded; no provider keys or raw model request payloads are retained.

Mock E2E setup remains mock-only: `test/e2e/env.sh` and `docs/e2e/mock-model.js` must not be changed to point at a provider. Historical acceptance records mentioning GLM remain historical evidence and are not current policy.

Run isolated policy tests with:

```bash
node --test test/unit/real-model-config.test.js
```
