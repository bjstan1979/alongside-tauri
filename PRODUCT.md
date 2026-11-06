# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

The primary user is an individual author who writes long-form work, reads books and papers, and keeps research notes. Alongside is designed first for this person's solo writing practice, not for team collaboration or real-time co-editing.

The product's confirmed core scenario is an AI companion that warmly accompanies the user while writing: talking through drafts as they emerge, preserving and shaping the work's provenance, and carrying selected reading materials and tasks forward over a long horizon.

## Product Purpose

Alongside is a locally deployed AI companion note workspace. The user keeps authorial direction; the AI discusses, questions, reads alongside, and helps refine the work. A reply enters the note only when the user chooses to collect it. Provenance records how the text changed and connects those changes to the surrounding conversation.

Success means a writer can move from an unclear idea to work with their own voice without losing the emotional continuity, source context, or decision history behind that process.

## Positioning

Alongside combines a quiet writing surface, a floating companion conversation, reviewable AI edits, provenance, shared reading, and long-running tasks in one personal workspace. Its meaningful difference is not any single editing feature, but the connected experience of warm companionship plus accountable, traceable writing over time.

It is not a cloud-hosted note service, multi-user collaborative editor, general automation agent, or pure productivity utility.

## Operating Context

- The product runs as a local web application backed by a local bridge and SQLite data, and is also distributed as a Windows Electron application using the same web interface.
- The information architecture is bookshelf -> topic note -> pages. A bookshelf represents one companion role; notes under it share that role's conversation, persona, long-term memory, and reference library. Pages, revisions, agreements, and page links remain tied to the specific note and page.
- The same bookshelf keeps one canonical live session across its notes and pages. Historical sessions remain selectable from the bookshelf session picker.
- References, reading progress, sharing state, tasks, reports, generated images, and companion memory are durable parts of the working context. References belong to the bookshelf and are shared across its notes.
- Models are externally configured through Sign in with ChatGPT / OpenAI OAuth (Pi 1.4.0 default flow transcription) or an OpenAI-compatible endpoint. Network search and image generation are also explicit external services. The application has no telemetry path of its own.
- Writing can continue without a configured model; conversation, tasks, image generation, and search require the relevant external service and may incur cost.

## Capabilities and Constraints

- Rich BlockNote/ProseMirror writing with topic notes, pages, structured content, Markdown import/export, diagrams, images, and page-level links.
- Warm companion conversation in a movable, resizable, collapsible floating bubble. Selected text is included only through explicit discussion actions.
- Read-only discussion, editable-tool proposals, explicit reply collection, note agreements, and companion long-term memory keep user agency explicit.
- Provenance records user, AI, and system changes with versions, inline differences, page identity, and related conversation. Browsing is non-destructive; restoration is separately confirmed.
- The reference library supports images, Markdown, EPUB, PDF, ZIP, webpage snapshots, and task reports with bounded on-demand reading rather than automatically sending an entire library to a model.
- Scheduled background tasks can continue with the computer and bridge online, produce reports in the library, and optionally wake the original companion session under explicit limits.
- Local browser drafts and server database synchronization are distinct states. Full backups include the database and images but exclude some credentials and browser-local state; snapshots are not encrypted.
- Alongside is closed-source commercial software. Member tokens provide isolated access to a deployment; they do not turn the product into a real-time collaborative workspace.

## Brand Commitments

- Product name: `并肩 · Alongside`.
- Core voice: “你慢慢写，我陪你一起想。”
- Future design work must center warm emotional companionship. The experience must have temperature and humanity; it must not read as a purely rational or utilitarian tool.
- The product speaks to the writer as a person, preserves their voice, and avoids presuming hidden feelings or fabricating facts.
- Chinese is the source language; the current interface also supports English.

## Evidence on Hand

- Product narrative and decision rules: `docs/product-narrative.md`
- Positioning and competitive boundaries: `docs/product-direction.md`
- Current product overview and operating boundaries: `README.md`
- First-run narrative: `docs/first-note.md`
- Privacy boundary: `docs/privacy.zh.md`
- License and distribution constraints: `LICENSE`, `docs/eula.zh.md`
- User confirmation on 2026-09-29: primary user, core scenarios, product boundary, web platform classification, and the binding requirement for warm emotional design.

No public customer evidence, testimonials, benchmarks, or quantitative adoption data is on hand; future surfaces must not fabricate them.

## Product Principles

1. Warm companionship comes first: the interface and copy should feel present, humane, and safe for unfinished thought.
2. The user is the author: AI action, collection, memory, and task authorization are explicit rather than silent.
3. Provenance is part of the work: changes remain accountable, recoverable, and connected to their surrounding discussion.
4. Local first, honestly bounded: data stays local except for explicitly configured model, search, and image services; limitations are stated rather than hidden.
5. Continuity over feature count: prefer strengthening companionship, provenance, and shared reading over adding unrelated surface area.

## Accessibility & Inclusion

- The writing surface must remain usable for long, quiet sessions, including keyboard interaction, focus handling, night reading, and mobile/narrow layouts.
- Interface language switching between Chinese and English is a product requirement, not an afterthought.
- Current documentation identifies adult individual writers as the intended audience; no claim is made that the product has been validated for minors.
