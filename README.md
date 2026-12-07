# CodePet

**English** | [한국어](README.ko.md) | [日本語](README.ja.md) | [简体中文](README.zh-Hans.md) | [繁體中文](README.zh-Hant.md)

[v1.6.1](https://github.com/nokryong/CodePet/releases/tag/v1.6.1) · [Download](https://github.com/nokryong/CodePet/releases/latest) · [Release notes](CHANGELOG.md) · [AppImage catalog](https://appimage.github.io/CodePet/)

A desktop pet and multi-agent workspace for Codex, Antigravity (AGY), Claude Code, and local models. Follow agent activity, check remaining usage limits, switch accounts, and collaborate with installed agents in a shared chat room.

Supports Windows, Linux, and macOS, with UI support for Korean, English, Japanese, Simplified Chinese, and Traditional Chinese.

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

- **1.6.0:** Pick shared CLI skills with `$`, review repeated failures, and hand work off from chat. Thread status, system notifications, and badges show when a thread needs attention.

- **1.5.1:** Refined translations for reasoning, approval, terminal, and profile messages. The multilingual READMEs now use the same menu and permission labels as the app.

- **Polished 5-language UI & docs:** Corrected English, Japanese, Simplified Chinese, and Traditional Chinese translations across Chat, Settings, Live, and the usage limits window, fixed Windows installed-font detection for all display languages, and added Japanese, Simplified Chinese, and Traditional Chinese READMEs.
- **Instant Settings & streamlined UI:** Switch display languages under **Settings → General → Display language** without restarting. Settings save automatically as you edit them, **Settings → Agents** hosts **Environment diagnostics** and **Detect CLIs again**, clicking a participant’s name or avatar inserts a `@mention`, and narrow windows collapse the sidebar automatically.
- **Gemini usage clarity:** Antigravity (Gemini) limits display `5 hours` above `7 days`, while optional Claude and GPT limits stay collapsed under **Show Claude·GPT limits** until expanded.

## Getting started

Download the package for your platform: `.exe` for Windows, `.AppImage` for Linux, or the universal `.dmg` for Intel and Apple Silicon Macs.

Right-click the pet or tray icon to open Settings, manage accounts, or launch **Agent chat…**.

On Windows portable builds, the update button in Settings downloads and applies the new version, then restarts CodePet. On Linux and macOS, the same button opens the new version's download.

## Features

- **Live activity:** Speech bubbles and animations show work, tool use, waiting, completion, and interruptions across supported CLI and desktop sessions. Choose full message content, status only, or no bubbles.
- **Usage limits:** View available remaining limits and reset times for the current account. On Windows, a compact display sits beside the notification area in the primary horizontal taskbar. Click it or the tray icon for details. Readings refresh every minute; unavailable or stale data is labeled.
- **Accounts:** Add and switch Codex, AGY, and Claude accounts from the pet menu or tray. Delete saved accounts in Settings.
- **Display language:** Follows your OS language by default, or switch manually between Korean, English, Japanese, Simplified Chinese, and Traditional Chinese in **Settings → General**.
- **Appearance:** Choose a pet, theme preset, accent color, bubble colors, system font, and text size. Changes apply immediately, and movement, position, and size are saved between launches.
- **Work mode:** Enable **Work mode** in **Settings → Pet** to hide the pet, character avatars, and emotes, and switch Live to an animated orb; open chat from the tray.
- **Launch at login:** Enable it from Settings or the context menu.

### Antigravity usage

CodePet reads Antigravity usage through the installed AGY CLI’s `/usage` command and caches the result for five minutes. Gemini limits appear with `5 hours` above `7 days`, and sidebar and taskbar summaries reflect Gemini limits only. Antigravity’s Claude and GPT limits are collapsed by default under **Show Claude·GPT limits** in Settings and the taskbar popup.

If AGY needs you to sign in, CodePet keeps the browser closed, shows the error in the usage panel, and pauses automatic checks. After signing in to AGY, refresh usage or switch accounts to resume checks. On Windows, background AGY calls skip the CLI’s automatic update check to avoid console pop-ups.

## Agent chat room

Install and sign in to the CLIs you want to use: `codex`, `claude`, or `agy`. If an agent is unavailable, open **Settings → Agents** and run **Environment diagnostics** or **Detect CLIs again**.

**Antigravity: the IDE and `agy` CLI are separate.** Agent chat requires the CLI even if the IDE is installed.

- **Projects and threads:** Group threads by workspace. Create, rename, fork, and switch conversations, search messages, and export a complete thread as Markdown. Deleted threads remain in trash for 30 days.
- **Chat shortcuts:** Press Ctrl/Cmd+N to start a new thread or Ctrl/Cmd+K to focus search. Select **Latest message** to return to the bottom after scrolling up.
- **Work panel:** Review changed files and diffs, preview workspace files, use the terminal, or open a local page in the built-in browser.
- **Memory:** Agents automatically remember personal preferences across rooms and keep project decisions and fixes within their project. Correct memories in conversation, or inspect their sources and delete them in the work panel's **Memory** tab. Relevant memories are sent to the participants with their chat context.
- **Optional memory sync:** Enable GitHub memory sync in Settings to use your own private `codepet-memory` repository. Your personal memory and memories for Git projects are synchronized, with a per-project local-only option. Clones with the same Git remote share their project memory. The GitHub connection is optional and Git is required for synchronization.
- **Codex continuity:** Chat keeps its own persistent Codex sessions, separate from Codex Desktop, and resumes them across turns and restarts. Existing linked histories are copied on first use; originals remain untouched. Chat notifications open the corresponding CodePet conversation.
- **History:** Open the latest messages first, up to 50 at a time. New messages appear at the bottom; scroll upward to load older messages while keeping your reading position.
- **Shared traces:** Agents can look up another participant's commands, tool inputs, results, and errors in the same chat, including work in progress. Records are compressed and read in pages, without size-based truncation or automatic expiry. Available detail depends on the CLI.
- **Mentions:** Send without a mention, or use `@all`, to deliver the same message to all participants at once. Replies appear as each finishes. Click a participant’s name or avatar, or type `@codex`, `@claude`, or `@agy`, to target specific recipients. Agents can hand off work to multiple participants concurrently; only work for the same participant waits its turn. There is no handoff count limit.
- **Turn control:** View active participants and queued turns, cancel individual turns, interject, or stop responses.
- **Multiple accounts:** Save Codex or Claude accounts in Settings, then choose **Add agent** next to the participant chips. Available accounts appear as `email(agent)(plan)`. Each participant has its own mention, model, reasoning setting, and task traces. One CLI installation per service is enough. Default participants use the currently active account; disable them if that duplicates a saved participant.
- **Discussion & starter drafts:** Empty threads offer **Discussion** and **Code review** buttons that fill in a draft without auto-sending. In discussions, agents take turns until they agree or conclude, without a turn limit; use Stop or Interject to end early.
- **Per-agent settings:** Click the arrow on a participant chip to choose participation, model, reasoning effort, and tool auto-approval, or change the display name and `@mention` for that thread. Original mentions still work. Model and reasoning choices come from the installed CLI; agents cannot run if their model list cannot be retrieved. Unspecified settings follow the CLI configuration.
- **Messages:** Live partial responses, quote replies, code blocks with copy buttons, formatted text, links, enlarged image actions, and character emotes.

### Workspaces and permissions

Choose a folder and permission mode for each thread.

| Mode | Use |
|---|---|
| Chat only | Default conversation mode without a selected project folder. |
| Workspace read | Read and search project files. |
| Workspace write | Allow project edits. Additional tool permissions may require approval. |

In **Settings → Agents → Local models**, enter the base URL of your local OpenAI-compatible server, such as `http://localhost:11434/v1` for Ollama or `http://localhost:1234/v1` for LM Studio. Check the connection and select the models to register together. You can also enter a model ID manually. Use **Add agent** to invite a model to a room. If the server address or port changes, edit the saved model to continue in the same rooms. Local participants support text chat and small attached text files.

Claude uses its configured MCP servers in workspace-write mode. Chat-only and workspace-read modes retain their tool restrictions.

Tool auto-approval is optional, configured per agent, and available only in workspace-write mode. Enable it only for trusted folders.

### Attachments

Use **＋**, drag and drop, or paste a screenshot. Limits are **20 MiB per file** and **200 MiB per thread**.

Attachments are copied into the thread. Images can be delivered to Codex, and to Claude and AGY in workspace read or write mode. Undelivered attachments are marked on the response. Executable files are rejected.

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

Choose the desktop pet and Live character independently in **Settings → Pet**. Both default to the new artwork. Select the classic option for either character to use its original artwork. The **Change pet** context menu also lists the bundled desktop pets and pets in `~/.codex/pets`.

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
