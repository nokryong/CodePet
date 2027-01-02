# CodePet

**English** | [한국어](README.ko.md) | [日本語](README.ja.md) | [简体中文](README.zh-Hans.md) | [繁體中文](README.zh-Hant.md)

[v1.8.40](https://github.com/nokryong/CodePet/releases/tag/v1.8.40) · [Download](https://github.com/nokryong/CodePet/releases/latest) · [Release notes](CHANGELOG.md) · [AppImage catalog](https://appimage.github.io/CodePet/)

A desktop pet and multi-agent workspace for Codex, Antigravity (AGY), Claude Code, and local models. Follow agent activity, check remaining usage limits, switch accounts, and collaborate with installed agents in a shared chat room.

The desktop app supports Windows, Linux, and macOS. From Android, you can follow and direct the agents running on your PC. The interface is available in Korean, English, Japanese, Simplified Chinese, and Traditional Chinese.

## Screenshots

[![CodePet main window with the project sidebar, agent chat, and desktop pet](리드미%20추가%20이미지/main.png)](리드미%20추가%20이미지/main.png)

**Work panel · Live voice chat**

<p>
  <a href="리드미%20추가%20이미지/right-side.png"><img src="리드미%20추가%20이미지/right-side.png" width="60%" alt="Chat alongside the work panel with Changes, Files, Terminal, and Browser tabs"></a>
  <a href="리드미%20추가%20이미지/live.png"><img src="리드미%20추가%20이미지/live.png" width="37%" alt="Live voice chat with a conversation sidebar and character"></a>
</p>

<details>
<summary>See settings screenshots</summary>

**Agent defaults · Global instructions**

<p>
  <a href="리드미%20추가%20이미지/setting-agent-1.png"><img src="리드미%20추가%20이미지/setting-agent-1.png" width="48%" alt="Per-CLI defaults, local models, and automatic handoff settings"></a>
  <a href="리드미%20추가%20이미지/setting-agent-2.png"><img src="리드미%20추가%20이미지/setting-agent-2.png" width="48%" alt="Global instruction editors for Claude Code, Codex, and Antigravity"></a>
</p>

**Accounts · Usage**

<p>
  <a href="리드미%20추가%20이미지/setting-auth.png"><img src="리드미%20추가%20이미지/setting-auth.png" width="48%" alt="Connected account management grouped by service"></a>
  <a href="리드미%20추가%20이미지/setting-usage.png"><img src="리드미%20추가%20이미지/setting-usage.png" width="48%" alt="Remaining usage and reset times for Codex, AGY, and Claude"></a>
</p>

**Pet · Theme**

<p>
  <a href="리드미%20추가%20이미지/setting-pet.png"><img src="리드미%20추가%20이미지/setting-pet.png" width="48%" alt="Desktop pet, Live character, chat emote, and speech bubble settings"></a>
  <a href="리드미%20추가%20이미지/setting-theme.png"><img src="리드미%20추가%20이미지/setting-theme.png" width="48%" alt="Color mode, theme presets, fonts, and font size settings"></a>
</p>

</details>

## Recent updates

- **1.8.40** Choose saved presets as default and additional agents with separate role instructions, keep the local embedded browser alive across conversation switches, and show exact participant names in the remote web status bar. The Android APK requires a separate signed release.
- **1.8.39** Protect existing settings from failed reads, preserve damaged originals, and retry transient Windows chat-save locks without suppressing saved messages.
- **1.8.38** Open user-attached images at original quality in an aspect-ratio-preserving viewer, including images larger than the thumbnail limit and images from paired remote clients.
- **1.8.37** Links within bold, italic and strikethrough Markdown are clickable in completed replies; incomplete streaming links remain inactive.
- **1.8.36** Choose which agents respond to group mentions and save reusable CLI presets with independent model, reasoning, mention and character settings.
- **1.8.35** Unsent drafts and work-panel state are now kept per chat; Markdown renders progressively during responses.
- **1.8.34** Choose additional default agents for new conversations, and see character emotes correctly in progress messages.
- **1.8.33** On a paired phone, open **Room settings** and select **Tool approval → Full access** under the agent’s name. Confirm on the phone.
- **1.8.31** Fixed replies getting stuck behind background processes. Auto-approval and retries keep the CLI's workspace policy. Review individual requests on desktop and Android.
- **Android 1.8.30** Fixed a blank confirmation dialog in CodePet Remote for Android. When you turn on tool auto-approval, the prompt and both action buttons now appear.
- **1.8.29** Ask an agent to “review all my memories” to review and update personal and current project memories, including archived entries.
- **1.8.28** improves shared memory retrieval and flags duplicate CLI installations and potential instruction conflicts in diagnostics.
- **1.8.27** removes cross-device chat and updates the usage window and remote PC tools.
- **1.8.26** adds taskbar visibility options and fixes the Windows startup switch.
- **1.8.25** improves agent handoffs and adds remote participant management, change review and terminal access on desktop and Android.
- **1.8.24** starts new chats with your chosen main CLI. Add participants per room and use `@all` to reach everyone active.
- **1.8.23** connects EXAONE to LG’s official API. Revoke and replace any LG key used with the old preset.
- **1.8.22** adds per-agent characters and a persistent desktop-only pet toggle, improves Korean memory search and prevents a single participant from ending a discussion by proposing a conclusion.
- **1.8.21** adds configurable API agents, five new reaction packs and memory source devices. It reduces Antigravity scans, cleans up Windows update files and fixes the Android system theme.
- **1.8.20** adds opt-in multi-agent competition mode with conflict checks, split diff view with Shiki syntax highlighting, a built-in browser element picker & capture, a 90-day local usage statistics dashboard with heatmaps, terminal & full-text file search, project folders & thread archiving, clarified AGY quota groups, and immediate mid-run `@mention` handoffs.
- **1.8.19** instructs agents to record unfinished work and recovery steps in shared memory and fixes Android 1.8.19 room settings and memory deletion.
- **1.8.18** adds remote model, reasoning effort, fast mode, and host-gated tool auto-approval controls across desktop and mobile.
- **1.8.17** adds the interactive **Agent room** tab in the chat work panel.
- **1.8.16** expands shared memory with ideas, preferences, and importance levels (1–5) and adds private GitHub sync for global agent instructions.
- **1.8.14–1.8.15** show real-time agent work steps and Codex mid-run progress updates directly in chat.
- **1.8.13** syncs memory usage across PCs, supports scheduled cleanup, and shares project memories for synced non-Git folders.
- **1.8.12** downloads and verifies Windows portable updates in the background, then installs on request.
- **1.8.8–1.8.11** bring multi-PC desktop switching, saved pairings, and consistent layouts across versions.
- **1.8.0–1.8.7** introduce Android multi-PC remote chat, file search, conversation recall, and automatic store lock recovery.

## Getting started

Download the package for your platform: `.exe` for Windows, `.AppImage` for Linux, or the universal `.dmg` for Intel and Apple Silicon Macs.

Right-click the pet or tray icon to open Settings, manage accounts, or launch **Agent chat…**.

On Windows portable builds, automatic update checks also download and verify new versions in advance. CodePet installs the update and restarts when you click the update button in Settings. On Linux and macOS, the same button opens the new version's download.

## Features

- **Live activity:** Speech bubbles and animations show work, tool use, waiting, completion, and interruptions across supported CLI and desktop sessions. Choose full message content, status only, or no bubbles.
- **Usage limits & statistics:** View available remaining limits and reset times for the current account. On Windows, a compact display sits beside the notification area in the primary horizontal taskbar. Click it or the tray icon for details, or open the **Usage stats** tab to inspect 90-day local token totals for Codex, Claude, and AGY with daily/weekly trends, same-period month-over-month comparisons, per-account breakdowns, and a weekday-by-hour heatmap. Readings refresh every minute; unavailable or stale data is labeled.
- **Accounts:** Add and switch Codex, AGY, and Claude accounts from the pet menu or tray. Delete saved accounts in Settings.
- **Display language:** Follows your OS language by default, or switch manually between Korean, English, Japanese, Simplified Chinese, and Traditional Chinese in **Settings → General**.
- **Appearance:** Choose a pet, theme preset, accent color, bubble colors, system font, and text size. Changes apply immediately, and movement, position, and size are saved between launches.
- **Work mode:** Enable **Work mode** in **Settings → Pet** to hide the pet, character avatars, and emotes, and switch Live to an animated orb; open chat from the tray.
- **Launch at login:** Enable it from Settings or the context menu.

### Antigravity usage

CodePet reads Antigravity usage through the installed AGY CLI’s `/usage` command and caches the result for five minutes. Gemini limits appear with `5 hours` above `7 days`, with manual period switching in the sidebar and quota views. Sidebar and taskbar summaries reflect Gemini limits only, while Antigravity’s Claude and GPT limits stay grouped and collapsed by default in Settings and the taskbar popup.

If AGY needs you to sign in, CodePet keeps the browser closed, shows the error in the usage panel, and pauses automatic checks. After signing in to AGY, refresh usage or switch accounts to resume checks. On Windows, background AGY calls skip the CLI’s automatic update check to avoid console pop-ups.

## Agent chat room

Install and sign in to the CLIs you want to use: `codex`, `claude`, or `agy`. If an agent is unavailable, open **Settings → Agents** and run **Environment diagnostics** or **Detect CLIs again**.

**Antigravity: the IDE and `agy` CLI are separate.** Agent chat requires the CLI even if the IDE is installed.

- **Projects, folders, and threads:** Group threads by workspace, organize them into project folders, and archive finished threads. Create, rename, fork, and switch conversations, search messages, and export a complete thread as Markdown. Deleted threads remain in trash for 30 days.
- **Chat shortcuts:** Press Ctrl/Cmd+N to start a new thread or Ctrl/Cmd+K to focus search. Select **Latest message** to return to the bottom after scrolling up.
- The **work panel** offers unified and side-by-side diffs with Shiki syntax highlighting, line comments, and hunk staging/reverting; file name and content search with line jumps and highlighted previews (content search respects `.gitignore` in Git repositories); an interactive terminal with `Ctrl/Cmd+F` search; a built-in browser with an element picker (⌖) that captures a selector and cropped image for your chat draft; and the **Agent room** showing live character activity.
- With **memory**, agents remember personal preferences, ideas, and importance-ranked (1–5) decisions across rooms and projects. Relevant memories go to participants with the chat context. Correct memories in conversation or inspect their sources and delete them in the work panel’s **Memory** tab. Agents can also look up earlier conversations in the same project.
- Memory search uses keywords by default. In **Settings → General → Semantic memory search**, on-device search downloads about 147 MB on first use and keeps the index local. Server mode sends questions and personal and project memory text to the configured endpoint. External servers require HTTPS and explicit permission.
- **Optional memory & instruction sync:** Enable GitHub sync in Settings to use your own private `codepet-memory` repository. Sync personal memory, Git or synced-folder project memories (with per-project local-only options), and global agent instructions for Claude, Codex, and Antigravity with local backups and conflict review. The GitHub connection is optional and Git is required for synchronization.
- **Codex continuity:** Chat keeps its own persistent Codex sessions, separate from Codex Desktop, and resumes them across turns and restarts. Existing linked histories are copied on first use; originals remain untouched. Chat notifications open the corresponding CodePet conversation.
- **History:** Open the latest messages first, up to 50 at a time. New messages appear at the bottom; scroll upward to load older messages while keeping your reading position.
- **Shared traces:** Agents can look up another participant's commands, tool inputs, results, and errors in the same chat, including work in progress. Records are compressed and read in pages, without size-based truncation or automatic expiry. Available detail depends on the CLI.
- **Mentions:** Choose a signed-in CLI in Settings as the main agent for new threads. Use Add agent to invite other CLIs, saved accounts, local models or API models. Messages without a mention go to the main agent. Use `@all` to reach all enabled participants at once, or click a name or type a mention to address one. In narrow windows, use the compact avatars or `+N` to edit participants or insert mentions. Agents can hand off work to multiple participants concurrently—including from mid-run progress messages without duplicate triggers—and delivery or queue status appears below the calling message.
- **Competition mode (opt-in):** When you explicitly start a competition in a Git workspace, 2–4 chosen agents solve the same prompt in separate Git worktrees. Review diffs side by side, see automatic conflict checks, and apply only the candidate you choose to your workspace.
- **Turn control:** View active participants and queued turns, cancel individual turns, interject, or stop responses.
- To choose a **skill**, type `$` to browse skills installed for Codex, Claude Code, and Antigravity, or enter `$skill-name` directly. The recipient gets the selected skill’s instructions. Any required tools still depend on its CLI and the thread’s permissions.
- The **sidebar** shows active work, approval requests, unread replies, and threads that need attention. System notifications and badges help you catch updates. When a tool fails repeatedly, open the work log from the alert or hand the task to another agent.
- **Multiple accounts:** Save Codex or Claude accounts in Settings, then choose **Add agent** next to the participant chips. Available accounts appear as `email(agent)(plan)`. Each participant has its own mention, model, reasoning setting, and task traces. One CLI installation per service is enough. Default participants use the currently active account; disable them if that duplicates a saved participant.
- **Discussion & starter drafts:** Empty threads offer **Discussion** and **Code review** buttons that fill in a draft without auto-sending. In discussions, agents take turns until they agree or conclude, without a turn limit; use Stop or Interject to end early.
- **Per-agent settings:** Click the arrow on a participant chip to choose participation, model, reasoning effort, and tool approval, or change the display name and `@mention` for that thread. Original mentions still work. Model and reasoning choices come from the installed CLI; agents cannot run if their model list cannot be retrieved. Unspecified settings follow the CLI configuration.
- **Messages:** Live partial responses, real-time work steps, quote replies, Shiki syntax-highlighted code blocks with copy buttons, formatted text, links, enlarged image actions, and character emotes.

### Workspaces and permissions

Choose a folder and permission mode for each thread.

| Mode | Use |
|---|---|
| Chat only | Default conversation mode without a selected project folder. |
| Workspace read | Read and search project files. |
| Workspace write | Allow project edits. Additional tool permissions may require approval. |

In **Settings → Agents → Local models**, enter the base URL of your local OpenAI-compatible server, such as `http://localhost:11434/v1` for Ollama or `http://localhost:1234/v1` for LM Studio. Check the connection and select the models to register together. You can also enter a model ID manually. Use **Add agent** to invite a model to a room. If the server address or port changes, edit the saved model to continue in the same rooms. Local participants support text chat and small attached text files.

Claude uses its configured MCP servers in workspace-write mode. Chat-only and workspace-read modes retain their tool restrictions.

Choose a tool approval default in Settings. Each CLI in a thread can follow that default or use Manual approval, Auto-approval, or Full access. This applies in workspace-write mode. New local and remote threads follow the default. Existing threads keep their previous choice. Changes apply to the next run. With Auto-approval, supported CLIs use AI to assess tool risks. Full access removes CLI approval prompts and workspace limits. Use it only for trusted tasks. Existing auto-approval settings stay at Auto-approval.

### Attachments

Use **＋**, drag and drop, or paste a screenshot. Limits are **20 MiB per file** and **200 MiB per thread**.

Attachments are copied into the thread. Images can be delivered to Codex, and to Claude and AGY in workspace read or write mode. Undelivered attachments are marked on the response. Executable files are rejected.

## Android remote access

Use [CodePet Remote for Android](https://github.com/nokryong/CodePet/releases/download/v1.8.33/CodePet-Remote-1.8.33.apk) on Android 8.0 or later. Your PC runs the agents and keeps the workspace, so leave CodePet running while you connect from your phone. Tailscale is built into both apps, so you can connect over the internet with no separate Tailscale app.

On a paired phone, open **Room settings** and select **Tool approval → Full access** under the agent’s name. Confirm on the phone. Update the host PC and the Android app. New remote threads follow the host default. Existing thread choices and explicit per-device limits stay in place.

1. On the PC, open **Settings → General → Remote access** and enable **Allow remote access from phone**.
2. Complete Tailscale sign-in with the same GitHub account on the PC and in the Android app.
3. Generate a pairing QR code on the PC and scan it in the Android app. Repeat for each PC you want to add. Select a PC at the top of the app to switch. If it goes offline, the app shows its status and retries the connection.

From the phone, you can create and search conversations, send messages and photos, respond to approval requests, and follow replies and work logs as they arrive. You can also choose skills, change models and reasoning effort, and manage queued turns. Check for updates in the Android app’s settings and confirm the installation when Android prompts you.

## Live voice conversation

Right-click the pet or tray icon and choose **Live voice chat…**. Sign in to the installed Codex CLI with a ChatGPT account, then press Start in Live. Use the microphone button to mute, type into the message box during a call, or end the call with the stop button. Closing the window also releases the microphone.

- **Conversations:** Select a conversation in the left sidebar to view its saved messages and continue it, or choose **New conversation** to start a new one. In narrow windows, use the menu button to open the sidebar.
- **Projects:** Each conversation keeps its own project folder. New conversations default to your user home directory, such as `C:\Users\<username>` on Windows. Click the project path above the conversation to open settings and choose another folder.
- **Permissions:** Choose **Ask for approval** to request approval for untrusted commands and additional access, **Approve for me** to allow ordinary workspace operations and request approval for extra access, or **Full access** for unrestricted file and network access. Approval requests appear inside Live. Changing permissions reconnects the call.
- **Delete:** Click **×** beside a conversation and confirm to delete its saved messages and dedicated Codex thread. Deleting an active conversation also ends its call.

Conversation models and voices are loaded from the signed-in Codex runtime. Refresh the list in voice settings after ending a call. The voice model uses the server default; its name is shown only when the connection supplies it. Codex currently exposes no selectable language catalog, so Live follows the language you speak.

Live shares the Settings and agent-chat theme. Its window can be resized, with the character capped at 200 pixels. Work mode replaces the character with an animated orb. Live keeps its Codex conversation separate from other chats and offers permission levels and approval prompts in its settings.

## Account switching

| Service | Behavior |
|---|---|
| Codex | Switch accounts without restarting through the local proxy, enabled by default. The first activation may require restarting an already-open Codex instance. |
| AGY | Switch the saved account and restart Antigravity. |
| Claude | New sessions use the selected account; existing sessions stay open. |

Switch away from the active account before deleting its saved profile. If Codex cannot connect after CodePet was forcibly closed, restart CodePet to restore the proxy configuration.

Linux AGY account storage requires Secret Service and `secret-tool` (`libsecret-tools` on Debian/Ubuntu).

## Controls

| Action | Result |
|---|---|
| Click the pet | Wave |
| Double-click | Open usage limits in Settings |
| Drag | Move the pet |
| Right-click the pet or tray icon | Open the menu |
| Click the taskbar display or tray icon | View remaining limits |
| Click a supported Codex completion or waiting bubble | Open that conversation |

**Hide** closes the hidden pet window after 30 seconds to reduce idle memory. CodePet stays in the tray and continues watching agent logs. Reopen the pet from the tray or use **Quit completely** to exit.

## Pets

The desktop pet and Live use the new artwork. Choose a desktop pet in **Settings → Pet** or **Change pet** in the context menu. You can also use pets installed in `~/.codex/pets`.

For a custom pet, place `spritesheet.webp` in a `pet/` folder beside the executable. Supported layouts use 192×208 cells in eight columns:

- **v1:** 1536×1872, nine rows.
- **v2:** 1536×2288, eleven rows; standard animations use rows 0–8.

## Data and privacy

Agent-chat conversations, attachment copies, and local task traces are stored in `~/.code-pet`. Set `CODE_PET_HOME` to change the location. Uninstalling the app leaves this folder in place. Deleting a chat also removes its traces.

Use a local folder on a filesystem that supports hard links for the chat store. Network/shared folders are not supported: writer recovery uses local process IDs and hostnames, which cannot reliably distinguish machines with duplicate names or separate PID namespaces. A lock belonging to another or unknown host is left intact; verify that no writer is active before attempting recovery. Do not remove a lock while another instance is using the store.

In agent chats, each participant resumes its native CLI session within the same chat, including after an app restart. Changing the account, working directory, permissions, model, or reasoning setting starts a new session. Saved-account participants use their own profile; deleting an agent chat does not delete native CLI history.

Live stores completed voice transcripts, typed messages, and its dedicated Codex sessions separately under `~/.codepet/live`, with history separated by account. Select a saved conversation in Live to continue after reopening the app. Earlier voice conversations may have no transcript if it was not recorded. Deleting a Live conversation removes its local message contents and its dedicated Codex thread.

CodePet does not copy CLI credentials into chat storage and redacts recognized credential patterns from task traces. Saved account profiles are stored separately under `~/.codepet/*-switch`.

Conversation context, supported attachments, and requested trace excerpts are passed to the selected agent CLI for processing by its provider. AGY prompts can temporarily appear in the operating system's process list while a response is running.

## Run from source

```bash
npm install
npm start
npm test
```

Open chat directly with `npx electron . --chat`, or check CLI setup with `node bin/code-pet.js doctor`.

Build for the current OS with `npm run dist`; only distributable packages are added to `artifacts/`, and temporary build files are removed. Close CodePet before building. The release workflow builds Windows, Linux, and macOS packages and includes checksums.

On Linux without FUSE mounting, run the AppImage with `--appimage-extract-and-run`. Release AppImages include `.zsync` files for AppImageUpdate. Wayland users need XWayland for automatic pet movement; explicit Electron platform settings take precedence.

### Experimental native pet on Windows

Close CodePet and run `node bin/code-pet.js --native-pet` from the source checkout. The pet and tray run on .NET Framework. Chat, Settings, Usage, and Live open in Electron on demand. An active chat continues if you close its window. The first time you choose a sprite sheet, Electron prepares a PNG cache for it.

The native pet follows external CLI activity. Automatic movement, activity bubbles, the taskbar usage widget, and local Codex proxy management are available in standard mode. The portable package starts in standard mode.
