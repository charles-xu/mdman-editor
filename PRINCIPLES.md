# Design Principles

The durable decision rules for this project, in priority order. When two
principles conflict, the earlier one wins. Agents: load this file before
proposing options on any tradeoff. Humans approve changes to this file.

## P1 — 保源文优先

**Rule:** When a convenience feature would rewrite untouched bytes or normalize
the whole document, we preserve the untouched blocks and write back only the
edited range.
**Because:** The file must remain a normal, maintainable Markdown source; a
WYSIWYG editor that silently reformats the rest of the file loses trust and
creates noisy diffs.
**Example:** Block stitching and minimal-range writeback keep unedited blocks
byte-identical; whole-document normalization is rejected as the default path.

## P2 — 离线与用户控制优先

**Rule:** When a feature wants network access, default-editor ownership, or an
implicit destructive action, we choose offline, explicit user control.
**Because:** Editing a local Markdown file must work without a service and must
not surprise the user with hidden uploads or changed file associations.
**Example:** Remote images are blocked by default and only localized on an
explicit command; the extension registers as `priority: "option"` instead of
taking over the default editor.

## P3 — 重能力按需加载

**Rule:** When a feature adds a large runtime or grammar to the entry path, we
keep the core editor light and load the heavy capability only when the document
needs it.
**Because:** Every webview is a fresh origin with no warm module cache; paying
for Mermaid, PlantUML, KaTeX, a dictionary or highlight.js on a plain document
is a direct cost to every open.
**Example:** Mermaid/PlantUML engines, KaTeX, the spelling dictionary and
lowlight are loaded on demand; a plain Markdown document must not load
`mermaid.min.js`.

## P4 — 状态变更必须可验证

**Rule:** When speed of shipping conflicts with a write path that can change
user data, we require an automated check and the preflight gate before the
change is accepted.
**Because:** Save/writeback, export, annotations and asset operations have
silent failure modes; a passing happy path is not evidence that untouched
content and rollback behavior are safe.
**Example:** Block-stitch and round-trip tests, DOCX/PDF fixtures and the
preflight privacy/architecture gates are required for changes touching writeback
or export.

## P5 — 交互语义一致且可预期

**Rule:** When two gestures could mean different things in different panels, we
keep the same gesture semantics and make exit/commit/cancel explicit.
**Because:** Users build muscle memory across the editor; an `Esc` that closes a
completion popup in one place but discards an editor window in another causes
accidental data loss.
**Example:** In the diagram editor, `Esc` only dismisses autocomplete and never
closes the window; leaving requires the explicit 「完成」 or 「取消」 button.

## Changelog

- 2026-12-30 — Initial set, drafted from README, commit history, and measured
  preflight; approved for trial by the project owner.
