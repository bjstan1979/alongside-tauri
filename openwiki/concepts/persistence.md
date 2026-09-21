---
type: "Reference"
title: "Persistence: SQLite, Memory, LocalStorage Envelope"
openwiki_generated: true
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T08:34:59.147Z
sources:
  - id: openwiki-source-ea70eb6c045047448e446296
    resource: repo://.gitignore
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
---


# Persistence: SQLite, Memory, LocalStorage Envelope

Alongside keeps every byte of state in one of three buckets, each with its own lifetime, owner, and trust boundary. This page enumerates the locations, the rule for each, and how they fit together across the bridge process, the browser tab, and the local filesystem.

## The three buckets

| Bucket | What lives here | Lifetime | Owner |
|---|---|---|---|
| **SQLite `alongside.db`** | Notes (`notes`), conversation history (`messages`), run logs (`events`), user records (`users`), small per-user state pointers (`state`) | Persistent across reboots; WAL mode lets the `sqlite3` CLI read while the bridge writes (`repo://alongside-bridge.js#L68-L70`) | Bridge process, scoped per `user` |
| **Plain-text memory files** | Cross-session long-term memory (`memory.md` for owner, `memory-{user}.md` for additional users) | Persistent; optimistic-locked on write (`repo://alongside-bridge.js#L362-L378`) | Bridge process |
| **Browser `localStorage`** | Bridge access token, current-note envelope (schema 2), persona, theme, focus, mode, font size, bubble position, legacy HTML/session mirrors, a transient log fallback | Per-tab, per-origin; never shared with the bridge directly | The host page (`alongside-notes.html`) |

Auxiliary outputs that participate in persistence:

- **`images/`** — base64 image data written via `POST /api/upload_image` (`repo://alongside-bridge.js#L282-L299`, route at `#L627-L638`). Served unauthenticated from `/images/...` so `<img>` tags render without a token (`repo://alongside-bridge.js#L686`). Names are `img-{timestamp}-{rand}.{ext}` and the directory is recreated on demand.
- **`.alongside-token`** — the auto-generated owner token, mode `0600`, written on first boot unless `ALONGSIDE_TOKEN` overrides it (`repo://alongside-bridge.js#L41-L50`).

## `alongside.db` — the bridge's authoritative store

`alongside-bridge.js` opens the database with `node:sqlite` (`DatabaseSync`) and immediately sets WAL mode and a 3-second busy timeout so external tools (`sqlite3` CLI) can read concurrently (`repo://alongside-bridge.js#L19`, `#L68-L70`). The full schema is created in one block:

| Table | Purpose | Key columns | Indexed by |
|---|---|---|---|
| `notes` | One row per note; identity is `note_uid` (immutable), not title or session | `id`, `note_uid`, `session`, `title`, `content_md`, `content_html`, `words`, `version`, `created_at`, `updated_at`, `user` | `idx_notes_uid` (unique on `note_uid`), `idx_notes_user_title` (`user, title, updated_at DESC`), `idx_notes_user_session` (`user, session, id`) (`#L170-L172`) |
| `messages` | Full conversation history; one row per user / assistant / tool / `system_note` turn | `id`, `user`, `session`, `role`, `quote`, `text`, `meta`, `turn_id`, `request_id`, `tool_call_id`, `tool_name`, `tool_calls_json`, `status`, `created_at` | `idx_messages_user_session`, `idx_messages_turn` (`#L145`, `#L179`) |
| `events` | Run logs with `level` ∈ {REQ, RES, ERR, INFO} and a free-form `detail` blob | `id`, `user`, `level`, `tag`, `detail`, `created_at` | `idx_events_user_id` (`user, id DESC`) (`#L180`) |
| `users` | Additional user records (each owns its own notes/messages/events); owner is implicit (main token) | `token` (PK), `name`, `created_at` | `idx_users_name_nocase` (case-insensitive lookup, `#L165`) |
| `state` | Small per-user pointers: `cur_session_{user}` and `cur_note_uid_{user}` track which note is currently open | `key` (PK), `value` | n/a — primary key only |

The immutable-UID invariant is enforced by a SQLite trigger (`repo://alongside-bridge.js#L173-L176`):

```sql
CREATE TRIGGER notes_note_uid_immutable
  BEFORE UPDATE OF note_uid ON notes
  WHEN OLD.note_uid IS NOT NEW.note_uid
  BEGIN SELECT RAISE(ABORT, 'note_uid is immutable'); END;
```

Legacy databases that pre-date `note_uid` are backfilled on boot — one UID per row, never deduped by title, never deleted (`#L125-L143`). Duplicate UIDs from early experimental runs are reconciled by keeping the first row's identity and rewriting the rest (`#L134-L143`). The host also backfills any missing UID on the fly via the same `noteUid()` shape used by the bridge (`#L28-L35` and `repo://alongside-notes.html#L1054-L1061`).

### Per-user isolation

Every query carries `user=?` and is parameterized; there is no query path that reads across users. The `user` column was added to `notes`, `messages`, and `events` via `ALTER TABLE ... ADD COLUMN` with a try/catch on the "duplicate column" error so old databases migrate forward without a rebuild (`#L157-L159`). Pre-migration rows default to `'owner'` (`#L160-L163`).

The owner identity is special: the main `.alongside-token` (or `ALONGSIDE_TOKEN` env) maps to `owner`, while tokens stored in the `users` table map to the matching row's `name`. The `authUser` helper explicitly refuses any user row whose lowercased name is `owner` so a legacy token cannot inherit owner privileges (`#L57-L63`). User creation is owner-only; tokens are 16 random bytes hex (`#L541-L557`).

### Save semantics

`POST /api/notes` performs compare-and-set on `version` so concurrent tabs cannot silently overwrite each other (`repo://alongside-bridge.js#L442-L483`). Lookup order is "by `note_uid` first, then by `id`; title and session are never part of identity" so two notes with the same title coexist (`#L458-L462`). Conflict responses always include the current `version` so the caller can retry without a separate read; the host serializes its own saves through a single Promise chain so the debounced 5-second save (`#L1229-L1237`) never races itself (`repo://alongside-notes.html#L1114-L1116`, `#L3670-L3673`). See `identity-and-snapshot.md` for the full protocol and `save-and-cas.md` (in the `workflows/` page set) for the end-to-end round-trip.

## Memory files — `memory.md` and `memory-{user}.md`

Long-term memory is stored as plain Markdown so users can read and edit it directly with any text editor. The bridge resolves the path with `memoryPathFor(uid)` (`repo://alongside-bridge.js#L25-L26`):

```js
const MEMORY_PATH = path.join(ROOT, "memory.md");
function memoryPathFor(uid){ return uid === "owner" ? MEMORY_PATH : path.join(ROOT, "memory-" + uid + ".md"); }
```

Writes go through `POST /api/memory` (`#L362-L378`):

- Body: `{ content: string, expected_content?: string }`.
- `content` must be a string; bodies larger than 256 KiB return `413 memory too large`.
- If `expected_content` is supplied and does not match the current file, the response is `409 { error: "memory changed", content: current }` so the host can resync the editor with the latest on-disk value before retrying. This is the optimistic-lock guard.
- Writes go to a temporary file named `memory.md.tmp-{pid}-{timestamp}` (or the per-user variant), are `rename`'d into place, and then `chmodSync(memPath, 0o600)`. The atomic rename means a crash mid-write leaves the previous good copy intact.

Reads (`GET /api/memory`) return `{ content }` with an empty string when the file does not exist (`#L353-L361`). The host's `loadMemory()` populates the settings panel from this endpoint on open (`repo://alongside-notes.html#L3146-L3160`).

## `images/` — image storage on disk

Two routes write to `images/`:

- `POST /api/image` shells out to the local `mmx` CLI and returns a `data:image/png;base64,...` URL (`repo://alongside-bridge.js#L264-L279`, route at `#L613-L624`). The temporary file is `unlink`'d in both success and failure paths so the system temp directory does not accumulate artifacts.
- `POST /api/upload_image` accepts a base64 data URL and persists it under `images/` with a name like `img-{timestamp}-{rand}.{ext}` (`#L282-L299`, route at `#L627-L638`). The regex `/^data:image\/(png|jpe?g|gif|webp);base64,(.+)$/` is enforced up front; extensions are normalized (`jpeg` → `jpg`); and the response carries the relative URL `/images/{name}` for embedding into the editor.

Static serving uses the whitelist pattern `/^\/images\/[A-Za-z0-9][A-Za-z0-9._-]*$/` so path traversal and absolute paths are rejected (`#L686`). Because `<img>` tags cannot carry `X-Alongside-Token`, this directory is intentionally auth-free; the README warns against placing non-public files there (`repo://README.md#L125`).

## `.alongside-token` — the bridge access token

Created on first boot (`repo://alongside-bridge.js#L41-L50`):

1. If `ALONGSIDE_TOKEN` is set in the environment, that value is used verbatim.
2. Otherwise the existing `.alongside-token` file is read; if present, its contents are used.
3. Otherwise a fresh 32-hex-character token (16 random bytes) is generated, written to the file with mode `0600`, and `chmodSync` is called defensively for filesystems that ignore the mode in `writeFileSync`.

`tokenEqual` uses `crypto.timingSafeEqual` after length-matching (`#L52-L56`) so the header check is timing-safe. Tokens arrive on each `/api/*` request as either `X-Alongside-Token` (preferred) or `?token=` (fallback for `sendBeacon` / `EventSource` paths that cannot set headers) (`#L57-L63`).

## Browser `localStorage` keys

The host page persists user preferences and a snapshot of the on-screen note in `localStorage`. Every key is namespaced under the `alongside` prefix so the page never collides with another application on the same origin.

| Key | Written by | Read by | Rule |
|---|---|---|---|
| `alongside_bridge_token` | `bridgeToken` set path (`repo://alongside-notes.html#L2296-L2319`) | `bridgeToken()` | The access token pasted once after the bridge prints it; subsequent reloads send it as `X-Alongside-Token` |
| `alongside.current_note.v2` (`CURRENT_NOTE_KEY`) | `persistCurrentWorkspace` (`#L1209-L1219`) | `readCurrentNoteEnvelope` (`#L1048-L1053`); `boot` / `restorePersistentSession` / `restoreWorkspaceForSession` | The schema-2 envelope: `{ schema:2, noteUid, id, session, version, html, updatedAt }`. Authoritative for "which note is on screen in this tab". A reader that does not match `schema === 2 && typeof html === "string"` returns `null` |
| `alongside.session` | `persistCurrentWorkspace` (`#L1217`); `setSession` callers (`#L1579`) | `state.session` init (`#L1072`); `restorePersistentSession` (`#L3749`) | Legacy mirror of the session id; the envelope is authoritative |
| `alongside.note` | `persistCurrentWorkspace` (`#L1216`) | `loadNote` (`#L1253`) | Legacy mirror of the HTML; the envelope's `html` field is authoritative |
| `alongside.cfg` | `#cfgSave` click handler (`#L3186-L3192`) | `cfg()` (`#L2379-L2381`) | Model configuration: `{ base, key, model }`. The API key never leaves the browser |
| `alongside.persona` | Persona save / reset handlers (`#L3200-L3218`) | `personaText()` (`#L2444-L2447`) | User-customized companion prompt; empty or missing falls back to `PERSONA_PROMPT`. Capped at 6000 characters on save (`#L3201`) |
| `alongside.theme` | `applyTheme` (`#L3118`) | `currentTheme` (`#L3122-L3124`) | One of `auto`, `paper`, `sepia`, `bamboo`, `night`. Anything unknown normalizes to `auto` |
| `alongside.focus` | Focus toggle (`#L3405`); `applyFocusPref` (`#L3141`) | `applyFocusPref` (`#L3141`) | String `"1"` / `"0"`; `applyFocusPref` reads `=== "1"` so any other value is off |
| `alongside.fontsize` | `applyFontSize` (`#L3735`) | `boot` (`#L3825-L3826`) | Editor font size in pixels; bounded to `[13, 26]` with step `0.5`; default `15.5` |
| `alongside.mode` | `saveAll` (`#L1223`) | `loadNote` (`#L1274-L1275`) | Companion engine mode — `quiet`, `companion`, or `active`. Membership in `COOLDOWN` is the validator (`#L1090`) |
| `alongside.bubblePos` | `saveBubblePos` (`#L1277-L1287`) | `loadBubblePos` (`#L1288-L1290`) | Floating bubble geometry `{ x, y, w, h, collapsed }`. Written on every drag-end |
| `alongside.logs` (`LOG_KEY`) | `flushLogs` fallback path (`#L1021-L1027`) | `fetchLogs` fallback path (`#L3245-L3247`) | A 100-entry ring buffer used only when the bridge is unreachable; flushed on next successful `POST /api/logs` and capped at 100 entries |
| `alongside.note.backup.{ts}` | `loadMDFile` (`#L3090`) | none — one-shot backup | Snapshot of the workspace HTML taken before an external Markdown import; timestamped so multiple imports stack |

These keys are not gitignored at the file level because `localStorage` is browser state, not a file. What is gitignored is the bridge-side files that hold the runtime data: `alongside.db*`, `memory*.md`, `images/`, `.alongside-token`, and any `*.key` / `.env` that might hold an OpenAI-compatible key (`repo://.gitignore`).

## File-level `.gitignore` rules

```gitignore
# 本地配置（含 API Key，切勿提交）
minimax.md
*.key
.env

# 系统文件
.DS_Store
Thumbs.db
images/
alongside.db-shm
alongside.db-wal

# 本地数据库（含对话正文，切勿提交）
alongside.db*

# node 依赖
node_modules/

minimax.txt

# 历史快照与截图（曾误提交，规则后补）
audit-snapshots/
docs/bughunt-ai-snaps/

# 跨会话长期记忆（含个人信息，运行时数据）
memory.md
memory-*.md

# 桥接访问令牌
.alongside-token
```

(`repo://.gitignore`.) Every bridge-side runtime file — the SQLite database and its WAL/SHM siblings, memory files (single-user and per-user variants), the dropped-image directory, and the access-token file — is covered, so a fresh clone ships empty and the first boot creates everything locally. The README reinforces the rule for `memory*.md` and `alongside.db*` so contributors do not accidentally commit conversation content (`repo://README.md#L119`, `#L168`).

## Invariants and failure modes

- **Per-user isolation** — every SQL statement that touches user data carries `user=?`; the bridge refuses to resolve a token whose user row's name is `owner` (case-insensitive) so legacy tokens cannot impersonate the principal.
- **Immutable UID + monotonic version** — the `BEFORE UPDATE OF note_uid` trigger (`repo://alongside-bridge.js#L173-L176`) prevents in-place rewrites; the CAS update bumps `version` by 1 in the same `WHERE version = ?` clause (`#L469-L473`).
- **Atomic memory writes** — `tmp + renameSync + chmodSync` means a crash mid-write leaves the previous file intact; the optimistic-lock `expected_content` prevents lost-update when two tabs edit memory concurrently (`#L362-L378`).
- **Envelope-first boot** — `boot()` reads the schema-2 envelope before any bridge call, so an offline tab restores its last-known state without needing a connection (`repo://alongside-notes.html#L3823-L3936`). The legacy keys (`alongside.note`, `alongside.session`) are mirrors only.
- **WAL + busy timeout** — external `sqlite3` queries against `alongside.db` do not block the bridge and vice versa (`repo://alongside-bridge.js#L68-L70`).
- **Auth-free `/images/`** — the whitelist regex `/^\/images\/[A-Za-z0-9][A-Za-z0-9._-]*$/` prevents path traversal; the README explicitly warns against placing non-public files in this directory.
- **Log fallback ring** — if `POST /api/logs` fails (file:// mode, bridge down), the host accumulates up to 100 entries under `alongside.logs` and re-tries on the next batch (`repo://alongside-notes.html#L1012-L1029`).
- **Single-flight save** — the host's `saveChain` serializes `performSaveNote`; concurrent debounced saves reuse the latest `expected_version`, and `flushBeforeUnload` skips its beacon when one is already in flight (`repo://alongside-notes.html#L1115-L1116`, `#L3662-L3673`).

## See also

- `/openwiki/architecture/local-bridge.md` — the bridge entrypoint, route table, and per-user query patterns.
- `/openwiki/concepts/identity-and-snapshot.md` — `note_uid`, `version` CAS, the schema-2 envelope, and `docEpoch`.
- `/openwiki/operations/security-model.md` — token mechanics, CORS allowlist, static-file whitelist, XSS defenses.
- `/openwiki/workflows/save-and-cas.md` — end-to-end save/CAS workflow including the `saveChain` queue.
- `/openwiki/workflows/startup-and-restore.md` — envelope-first boot and conflict-resolution path.
