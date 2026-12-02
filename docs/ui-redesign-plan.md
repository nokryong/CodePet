# CodePet UI Redesign Plan

Status: phases 1–2 done, paused 2026-12-01 17:35 (see "Next tasks")
Owner: Claude (lead) · Feature implementation: Codex · Design: Gemini (Antigravity)

## Goal

Turn the chat window into a single main window that looks and works like a dedicated agent desktop app (Codex-style), while staying light.

- Projects (folder) → threads, plus threads without a project.
- Settings and usage move into the main window as pages.
- Pet and speech bubble remain separate always-on-top windows. Clicking the pet opens the main window.

## Hard constraint: stay light

Every change must keep this budget. Reviews reject anything that breaks it.

- No new runtime dependencies. No UI framework, no icon/font packages. Vanilla JS + CSS, inline SVG icons.
- One main renderer. Settings/usage pages are built only when first opened, not at startup.
- Keep `releaseHiddenWindow` behavior: a hidden main window still releases its renderer.
- No `backdrop-filter`, large `box-shadow` stacks, or infinite CSS animations. Animate only `opacity`/`transform`.
- Sidebar renders only visible project groups (collapsed groups render no thread rows).
- Measure before/after: idle main-window renderer memory (`process.getProcessMemoryInfo()` / Task Manager). Target: no increase over the current chat window.

## Target layout

```
┌ titlebar ───────────────────────────────────────────────┐
├ sidebar ───────┬ thread ───────────────────┬ side panel ┤ (side panel collapsible, phase 5)
│ [+ 새 스레드]   │ header: title · project ⋯ │ changes /  │
│ search         │                            │ agents /   │
│ 프로젝트        │ messages                   │ traces     │
│  ▾ desktop-pet │                            │            │
│     thread …   │                            │            │
│  ▸ other-proj  │                            │            │
│ 채팅            │ composer                   │            │
│   thread …     │ [agents] [permission] [send]│           │
│ ─────────────  │                            │            │
│ usage mini bars│                            │            │
│ 계정 · 설정     │                            │            │
└────────────────┴────────────────────────────┴────────────┘
```

- Empty thread: centered large composer with a `프로젝트 선택 / 프로젝트 없음` picker.
- Header keeps only title + project path. `토론`, `내보내기`, `계정 추가` move into a `⋯` menu.
- Agents and permission mode move to small pills under the composer.

## Data model

- `index.json` gains `projects: [{ id, name, path, createdAt, collapsed }]`.
- Session meta/index entry gains `projectId` (`null` = no project).
- Migration on load: sessions with a `workspace` and no `projectId` are grouped by normalized path into projects (name = folder basename). Idempotent.
- A thread's workspace = its project path. Threads without a project keep the existing per-session workspace chip behavior.

## Phases

| # | Work | Owner | Files |
|---|------|-------|-------|
| 1 | Design tokens + main-window shell, sidebar/header/composer visual | Gemini | `src/app-theme.css`, `src/chat.css`, `src/chat.html` |
| 2 | Projects data model, migration, IPC, grouped sidebar rendering | Codex | `src/chat/chat-store.js`, `src/chat/chat-ipc.js`, `src/chat-preload.js`, `src/chat.js`, tests |
| 3 | Header `⋯` menu, composer pills, empty-thread home | Codex (logic) + Gemini (visual) | `src/chat.js` / `src/chat.html`, `src/chat.css` |
| 4 | Settings and usage as lazy pages in the main window; pet click opens main window | Codex | `src/main.js`, `src/settings*.js`, `src/usage*.js` |
| 5 | Side panel: changed files / diff, agent status, traces | TBD | new module |

### File ownership contract (phases 1–2)

- Gemini owns markup and CSS: `chat.html`, `chat.css`, `app-theme.css`. Keep every existing element `id` so `chat.js` keeps working; move elements, don't rename them.
- Codex owns logic: `chat.js`, `src/chat/*`, `chat-preload.js`, tests.
- Shared class names for the grouped sidebar (Codex renders, Gemini styles), all inside `#session-list`:
  - `li.sidebar-section` > `.sidebar-section-title` (`프로젝트`, `채팅`)
  - `li.project-group` (`.is-collapsed`, `.is-active`) > `.project-head` (`.project-toggle`, `.project-name`, `.project-new-thread`) + `ul.project-threads` > existing `li.session-item`
  - `#btn-new-project` button in `.sidebar-head`

### Phase 4 caution

`src/main.js` and `src/provider-usage.js` currently have uncommitted changes from other work (Antigravity auth removal). Do not start phase 4 until those are committed or their owner confirms.

## Progress log

- 17:20 Plan written. Phase 1 → Gemini, phase 2 → Codex started.
- 17:23 Claude: phase 5 backend done in parallel. `src/chat/chat-workspace-git.js` (`listChanges(cwd)` → branch + changed files with +/- counts, `fileDiff(cwd, file)` → unified diff capped at 256 KiB; read-only git, 5 s timeout, no deps). Tests: `test/chat-workspace-git.test.js` (4 pass). Not wired to IPC/UI yet — wiring goes into `chat-ipc.js` after phase 2 lands.
- 17:30 Codex: phase 2 committed (`e4789f0`). Projects catalog in `index.json`, `projectId` on sessions, idempotent workspace→project migration (catalog saved before session edits), project create/rename/remove/collapse IPC, grouped sidebar rendering. Tests: `test/chat-projects.test.js`.
- 17:30 Gemini: phase 1 done, uncommitted (`src/app-theme.css`, `src/chat.css`, `src/chat.html`). Codex-style tokens, new sidebar head/bottom, header `⋯` menu (`<details>`), composer pills, `#side-panel` shell. All previous ids kept; no blur, no infinite animations.
- 17:32 Claude review: class contract between phase 1 CSS and phase 2 rendering matches. Full `node --test`: 1401 pass, 1 fail — the failure is in `artifacts/update-helper-fix/` (separate old worktree picked up by the runner), not in this branch.

## Next tasks (in order)

1. **Commit phase 1** (Gemini's three files) after a visual check in the running app (`npm start`).
2. **Phase 3 wiring in `chat.js`** (Codex):
   - `#header-menu`: close on item click, outside click and `Escape`.
   - `#btn-sidebar-accounts`: open the account popover/page.
   - `#sidebar-usage-mini`: render from usage-monitor data. Rows must be data-driven (currently hardcoded Claude/Codex/Gemini placeholders; Grok is missing and Antigravity is labeled "Gemini").
   - Empty-thread home: centered composer + project picker (`프로젝트 선택 / 프로젝트 없음`).
   - Gemini styles the home screen (`chat.css`).
3. **Phase 4: settings and usage inside the main window** (Codex). Blocked until the uncommitted Antigravity auth work in `src/main.js` / `src/provider-usage.js` is committed or its owner confirms. Pages are built lazily on first open; keep `releaseHiddenWindow`.
4. **Phase 5: side panel**. Backend `src/chat/chat-workspace-git.js` is ready (uncommitted). Remaining: IPC `chat:workspace:changes` / `chat:workspace:diff` in `chat-ipc.js` (path must be the active thread's project/workspace, never renderer-supplied), enable `#btn-side-panel`, render file list + diff (plain `<pre>` with line classes, no highlighter library), refresh only on run end, not on a timer.
5. **Memory measurement**: Codex measured phase 2 on Windows Electron (900px window, 224 threads, idle renderer private memory) **48.6 → 45.0 MiB**. Still to do: re-measure after phase 1 CSS is committed and after phase 3, same method.
6. Codex's temporary verification files were left in `tmp/` (cleanup was blocked by the auto-approval policy). Review and delete manually.
7. Test runner hygiene: exclude `artifacts/**` from `node --test` so stale worktrees don't produce false failures.

## Extension sprint (17:4x, 10 min)

- Codex: `#header-menu` close (item click / outside click / `Escape`); phase 5 wiring.
  - IPC `chat:workspace:changes({ sessionId })` → `listChanges(workspace)`, `chat:workspace:diff({ sessionId, path })` → `fileDiff(workspace, path)`. Workspace is resolved in main from the session/project, never taken from the renderer.
  - Enable `#btn-side-panel` to toggle `#side-panel[hidden]`. Load changes when the panel opens and when a run ends; no polling.
  - DOM inside `#side-panel-body`: `.changes-summary` (branch, file count) · `ul.changes-list` > `li.change-item[data-status]` > `.change-path` + `.change-stat` (`.stat-add`, `.stat-del`) · clicking an item renders `pre.diff-view` with one `span.diff-line` per line plus `.is-add` / `.is-del` / `.is-hunk` / `.is-meta`. Empty/non-repo: `.changes-empty`.
- Gemini: style the side panel contract above in `chat.css` (no syntax highlighter, monospace token, long diffs scroll inside `pre.diff-view`).

### Extension sprint result (17:48)

- Codex: header menu close + side panel wiring committed locally (`160b794`), tests in `test/chat-workspace-panel.test.js`.
- Claude: `chat-workspace-git.js` now diffs against git's empty tree when the repo has no first commit (was failing on `HEAD`). Test added.
- Gemini: side panel CSS done; fixing the 560px layout (permission pill overlaps the open panel).
- Remaining before push: commit Gemini's phase 1 + side panel CSS (`chat.html`, `chat.css`, `app-theme.css`) after the 560px fix, then push the branch.

## Session 2 (2026-12-01 22:10~, no time limit)

### Merge of origin/main (`bef0df0`, local)

main moved 26 commits ahead (v1.3.0 → v1.3.6), including the app-wide minimal redesign (#33), per-CLI pets (#34), local file links, default models and Antigravity image attachments (#38).

- Visual language: **main's shared tokens (`app-theme.css`) are the source of truth** for every window. Chat-only layout tokens (`--radius-sm`, `--shadow-md`, `--titlebar-h`, …) are aliased onto them at the end of `app-theme.css`.
- Structure: Codex-style layout from phases 1–3 is kept.
- `chat.css` is provisional: our layout + main's feature styles appended at the end (`/* --- Merged from main ... */`). Needs visual harmonization.
- The old uncommitted Antigravity-auth WIP was stashed (`git stash list`), not dropped; main already deleted those files, but the stash still differs from main in `main.js` / `provider-usage.js`. Owner to decide. `main.js` is now clean, so phase 4 is unblocked.
- Tests: 758 pass, 0 fail, 1 skipped.

### Assignments

- Gemini (design): harmonize `chat.css` into main's visual language; remove rules that the appended main block or the aliases make redundant; verify 900px / 560px with the side panel open and closed, empty thread, jump-to-latest, pet avatars. Do not change token values in `app-theme.css` without checking `settings.css`, `usage.css`, `live.css`.
- Codex (feature), phase 3:
  1. `#sidebar-usage-mini` from real usage-monitor data, one row per available provider (Grok included, Antigravity labeled correctly). Replace the static rows in `chat.html` with an empty container; keep the `usage-mini-*` classes. Push updates only on change, no polling in the renderer.
  2. `#btn-sidebar-accounts`: open the accounts settings section (temporary until phase 4).
  3. Empty-thread home: centered composer + project picker (`프로젝트 없음` / projects / `+ 프로젝트 추가`). `Ctrl+N` creates the thread in the current project.
  4. Then phase 4.

### Session 2 result

- `d73e054` Gemini: chat.css harmonized with the shared minimal design; temporary token aliases removed.
- `974e37a` Codex: phases 3–4. Sidebar quotas for all four providers (event-driven), project picker on empty threads, `Ctrl+N` in the current project, settings/accounts/usage as a lazily loaded page inside the main window (shadow DOM, loaded on first open), separate settings window removed. Idle renderer private memory (224 threads, settings not opened): 49.0 → 47.2 MiB.
- Tests: 759 pass, 0 fail, 1 skipped.
- All five phases are in. Open items:
  1. Real-use checks: account switching from the embedded settings page, native pet click → main window.
  2. `974e37a` rewrote `src/settings.js` line endings (≈1.7k lines of churn for ~50 real changes). Normalize via `.gitattributes` if it recurs.
  3. Stashed Antigravity-auth WIP: owner decision.

## Session 3 (2026-12-02): fast mode and side panel tools

### A. Fast mode (bolt toggle)

Reference: `mobile-codex` (`app/src/main/assets/web/app.js` `fastTier()` / `updateFastButton()`, `index.html` `#fast-mode` with `#i-bolt`, `Engine.java` `serviceTier`).

- UI: bolt icon button `#btn-fast-mode` in the composer toolbar next to the permission pill. `aria-pressed` reflects state; disabled (with tooltip reason) when no participating agent supports it. Tooltip when on/off: "Fast 모드 켜짐/켜기 · 사용량·요금이 더 높을 수 있습니다."
- State: per-CLI default in settings (next to default model/effort) + per-thread override, stored like effort. Default off.
- Codex: supported when the selected model's catalog entry lists `serviceTiers` (or `additionalSpeedTiers`) containing `fast` or `priority`; run with `-c service_tier="<tier>"` in `chat-argv.js`. Unsupported → never send the flag.
- Claude: `--settings '{"fastMode":true}'` in `chat-argv.js` (setting key verified in the installed Claude Code). Treat as supported only where the CLI accepts it; failures surface as a normal run error, no silent retry.
- Message label shows a small bolt when the turn ran in fast mode.

### B. Side panel tools (Codex/Claude style)

Tabs in `#side-panel`: `변경사항` (existing diff), `파일`, `터미널`, `브라우저`. Each tab is created on first open and torn down when the panel closes; nothing runs while hidden.

- 파일: lazy folder tree of the thread workspace (readdir per expanded folder, ignore `.git`/`node_modules`), read-only preview for text files up to 256 KiB; open externally via existing local-link actions. Paths resolved in main, never trusted from the renderer.
- 터미널: v1 is a command runner (spawn the user's shell with pipes in the workspace, streamed output, stop button). No `node-pty` native dependency in v1; revisit only if interactive TUIs are required.
- 브라우저: one `WebContentsView` (or `<webview>`) created on first open, destroyed on close; address bar, back/forward/reload; `localhost` preview is the main use. No node integration, separate partition.
- Weight budget: idle main-window renderer memory must not grow with the panel closed; each tool's cost is paid only while its tab is open.

### C. From `litera-ai` (Dockit-Novel)

- Proposal → approve → apply only the changed ranges (never rewrite whole files; preserve CRLF), and mark stale proposals as needing re-check. Candidate for a later diff-panel step: per-hunk accept/revert.
- Nothing else to adopt now (Tauri shell, novel-specific review flows are out of scope).
