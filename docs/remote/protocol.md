# CodePet Remote Protocol (v1)

CodePet on Android or on another desktop controls the CodePet running on a
host PC. The agents and workspaces stay on the host.

## Cross-device chat

**기기간 대화** is one room shared across projects. A phone coordinates membership
and can display or send messages through any participating PC. PCs exchange
messages directly using the built-in connection, even while the phone is asleep.

1. Enable remote access on each PC under the same Tailscale login. Pair the
   Android app with each PC as usual.
2. Open **기기간 대화** in the local chat sidebar on each PC and choose **참여하기**.
   The phone can also enroll a PC when its pairing grants host management.
3. On the phone, open **기기간 대화** from the room list. Use **참가자 설정** to
   enroll the PCs, choose CLIs and set the main participant. Keep all member
   PCs online while saving the selection. Select a device-qualified mention
   chip to address one CLI. An unqualified message goes to the main participant
   and the group mention goes to all enabled participants.
4. Each PC defaults to chat mode. Choosing a folder on that PC enables
   workspace tasks after approval on the executing PC or its managing phone.
   A single decision consumes the pending approval. Project sessions, saved
   permissions, workspace contents and command traces stay separate. Replies
   are visible to every participant, including newly added devices.

### Delivery and recovery

- A supporting host advertises `deviceConversation: 1` in `GET /v1/health`.
  The mobile app verifies the saved PC ID before attaching its existing bearer
  token to `POST /v1/device-room`. The first authorized phone to join manages
  that PC's room link. Revoking the pairing disconnects it. Leaving a room
  retains the local transcript and cancels outstanding work on the PC.
- The phone distributes PC identities, hostnames and Ed25519 public keys.
  `POST /v1/device-room/sync` accepts same-login sidecar requests from enrolled
  peers with a signed room, sender, recipient, timestamp and fresh nonce.
  A signed `wake` carries no prompt. The recipient immediately pulls from
  the pinned host and coalesces concurrent wakeups. Each signed page carries
  up to 20 of the sender's events, a separate list of outstanding requests
  for that destination, and transient assistant drafts. Full pages trigger
  another pull, up to 16 pages per burst.
- Hosts advertising `deviceRoomEvents: true` provide the managing phone
  with a private authenticated `GET /v1/device-room/events` stream. A fresh
  connection receives a snapshot. Draft updates use the same message IDs as
  the final replies and are discarded on cancellation. They never enter the
  transcript, prompt history, mention dispatch, or general event replay.
- Every PC maintains its own sequence and a Lamport clock. A three-second
  recovery pull catches missed notifications and older peers. The screen shows the
  latest 200 messages. Reading history cannot initiate a run. Only the named
  destination accepts a request, keyed by message and participant, and stores
  its state before starting the CLI. An interrupted run becomes **상태 확인 불가**.
  Agent handoffs stop on a cycle or after three participants.
- A phone that cannot reach a PC retains unsent text for explicit retry.
  An uncertain retry uses the original message ID and accepting PC. Queued
  messages need that PC and the destination to reconnect. Requests older than
  30 minutes require confirmation. Changes to the local folder or participant
  selection invalidate outstanding requests for the prior configuration.

## Connect from another PC

1. Enable remote access in CodePet on both PCs and sign both into the same
   Tailscale account using the connection built into CodePet.
2. On the host, choose **Pair new device** in **Settings → Remote access**.
3. On the connecting PC, select the host at the top of the chat sidebar and
   enter its one-time 8-character code. **Open remote window** in Settings
   provides the same connection in a separate window. Both views share saved
   pairings. The host can revoke them in its device list.
4. Select **This PC** to return to the local chat. Returning to the same
   remote PC reopens its active view. If that view crashes, chat returns to
   **This PC** and the remote PC can be selected again.

Desktop discovery and outbound requests use the same embedded node as
incoming connections. A loopback-only, authenticated sidecar endpoint exposes
discovery and forwards the existing `/v1/` API to same-account CodePet hosts.
The desktop window serves bundled assets in a private Electron session. It
does not load webpages from the remote host. The phone is not involved in
desktop pairing or later connections. Hosts that already support Android
pairing can accept the desktop client without changing the pairing protocol.

## Topology

```
Phone APK                                   Home PC
┌───────────────────────────┐               ┌──────────────────────────────────┐
│ WebView (src/remote-web)  │               │ CodePet (Electron main)          │
│   http://127.0.0.1:<p>  ──┼─ tsnet AAR ───┼─▶ codepet-remote sidecar (tsnet)  │
│                           │  (tailnet)    │     :7420 on tailnet              │
└───────────────────────────┘               │       └─▶ 127.0.0.1:<bridge>      │
                                            │           remote bridge (this doc)│
                                            └──────────────────────────────────┘
```

- The bridge listens on **127.0.0.1 only**. It is never bound to a LAN or public address.
- The PC sidecar joins the user's tailnet (GitHub login), listens on tailnet port `7420`,
  and forwards to the bridge. It adds `X-CodePet-Tailnet-Login: <login>` from `WhoIs`.
  The bridge rejects requests whose login differs from the PC's own tailnet login.
- The phone AAR joins the same tailnet in userspace (no Android VPN permission) and exposes
  a loopback proxy `http://127.0.0.1:<p>` that forwards to `<pc-hostname>:7420`.
  The WebView only ever talks to that loopback URL.
- For development the bridge can be reached directly at `http://127.0.0.1:<bridge>`.

### Embedded connection interface

- Desktop launches `codepet-remote --state-dir <private-dir> --hostname <name>
  --bridge-port <port>` with a random `CODEPET_REMOTE_BRIDGE_SECRET` in its process
  environment. The sidecar overwrites the private `X-CodePet-Sidecar` header
  before forwarding and authenticates the peer before adding the login header.
  It emits one JSON object per line on stdout when the
  Tailscale state changes: `{"state":"NeedsLogin|Running|...","authUrl":"...",
  "host":"pc.example.ts.net","login":"..."}`. `host` and `login` are present
  when ready. The login URL is transient and must stay out of logs and history.
- The Android library exposes `Mobile.newClient(stateDir, hostname)`,
  `Client.status()`, `Client.openProxy(host, port)`, and `Client.close()`.
  Call them off the Android UI thread. State lives in the app's private storage.
  `status()` adds `peers: [{ host, online }]` for nodes owned by the same
  tailnet account. Android uses it to show network status for registered PCs.
  The selected PC's HTTP and event-stream responses determine whether CodePet is
  reachable. `openProxy()` returns
  an opaque loopback base URL (including a random path). Resolve relative paths such as
  `v1/rooms` against that URL to preserve the path component. `close()` stops both
  the local proxy and the embedded node. The proxy accepts cross-origin requests only
  from Android's bundled `https://appassets.androidplatform.net` WebView content.
- The embedded nodes sign in through Tailscale's browser login. Users may choose
  GitHub as the identity provider there. GitHub memory-sync credentials are never
  passed to the node or included in the pairing QR.

## Pairing and auth

Defense in depth on top of tailnet identity: the phone pairs once with each PC.
When reconnecting to a registered PC, the Android UI checks the ID returned by
`/v1/health` before sending the saved pairing token.

1. PC settings → Remote access shows a QR with JSON:
   `{"v":1,"host":"<pc tailnet hostname>","port":7420,"code":"<one-time code>","fp":"<pc id>"}`.
   The code is 8 base32 characters, valid for 5 minutes, single use.
2. Phone: `POST /v1/pair` `{"code":"...","deviceName":"Galaxy S30"}` →
   `{"deviceId":"...","token":"<43-char base64url>","pcId":"...","pcName":"..."}`.
   The PC stores only a SHA-256 hash of the token.
3. All other requests: `Authorization: Bearer <token>`.
   Unknown or revoked token → `401 {"error":"unauthorized"}`.
4. PC settings lists paired devices (name, last seen) and can revoke each.

## HTTP API (JSON, UTF-8)

Errors: `{"error":"<code>","message":"<human text>"}` with 4xx/5xx.

| Method | Path | Body / query | Result |
|-|-|-|-|
| GET | `/v1/health` | – | `{"ok":true,"pcName":"...","version":"1.8.0"}` (no auth) |
| POST | `/v1/pair` | `{code, deviceName}` | see above (no auth, rate limited) |
| GET | `/v1/rooms` | – | `{"rooms":[{id,title,projectName,updatedAt,busy,unread}]}` |
| GET | `/v1/rooms/:id/messages` | `?before=<messageId>&limit=50` | `{"messages":[Message],"hasMore":bool}` oldest→newest |
| POST | `/v1/rooms/:id/messages` | `{"text":"...","clientId":"<uuid>"}` | `{"message":Message}` (idempotent by clientId) |
| POST | `/v1/rooms/:id/cancel` | – | `{"ok":true}` cancels running turns |
| POST | `/v1/approvals/:approvalId` | `{"decision":"approve"\|"deny"}` | `{"ok":true}` |
| GET | `/v1/events` | `?since=<eventSeq>` | `text/event-stream` (below) |

`Message`:
```json
{"id":"m...","sessionId":"s...","author":"user|claude|codex|agy|local|system",
 "authorName":"클","text":"markdown","ts":1796600000000,"status":"done|streaming|error"}
```

Agent replies can include `steps: Step[]` containing up to 400 steps from the run. A
`Step` is `{id, type, tool, target, detail, status, at}`. Its `status` is
`running`, `done` or `failed`, and `at` is the first observed time in epoch
milliseconds. The `type` is one of `read`, `edit`, `write`, `delete`, `command`,
`search`, `web`, `plan`, `agent`, `think` or `tool`. The `tool` and `detail`
fields can be null and the `target` can be empty. Display text is redacted and
length-limited.

## Event stream (Server-Sent Events)

`GET /v1/events` keeps one stream open. Each event:

```
id: <eventSeq>
event: <type>
data: <json>
```

| type | data |
|-|-|
| `room.updated` | `{room}` (same shape as `/v1/rooms` items) |
| `message.added` | `{message}` for a user message or an agent update sent during a run. Keeps the active stream and steps in place. |
| `message.delta` | `{sessionId, messageId, author, authorName, text}` appended streaming text. `messageId` is a temporary stream id |
| `run.step` | `{sessionId, agent, runId, step:Step}`. Within a run, replace a previous step with the same `step.id`. Sent without an `id:` line and not kept for replay. After a reconnect, read the steps from the finished message's `steps` instead. |
| `message.done` | `{message, streamId?}` final text and status. Replace the streaming bubble `streamId` with `message` |
| `turn.status` | `{sessionId, agent, state:"thinking\|running\|done\|error"}` |
| `approval.requested` | `{approvalId, sessionId, agent, agentName, summary, detail}`. Sent again for pending requests when a stream opens without `since` |
| `approval.resolved` | `{approvalId, decision}` |
| `ping` | `{}` every 25 s |

Reconnect with `?since=<last id>`; the bridge replays up to the last 500 events,
otherwise sends `event: resync` and the client reloads `/v1/rooms`.

## Limits

- Request body ≤ 64 KB (except image attachment upload ≤ 8 MB). Message text ≤ 16,000 chars.
- Pairing: 5 failed codes per minute → 429.
- File browsing and terminal remain out of scope for v2.

## v2 Extensions (Full Mobile CodePet Upgrade)

All v2 additions are backward-compatible with v1 clients.

### Extended `Room` and `Message` fields

- `Room` adds optional:
  - `projectId`: string | null
  - `archived`: boolean on both room lists and room details. Older hosts omit the field, so clients hide the archive toggle when it is absent.
  - `permissionMode`: `"chat" | "workspace-read" | "workspace-write"`
  - `agents`: `[{ id, name, mention, providerId, enabled, available }]`
- `Message` adds optional:
  - `parts`: `[{ type: "text", text } | { type: "emoticon", key, folder, file }]`
  - `emoticons`: `[{ key, folder, file }]`
  - `replyTo`: `{ messageId, author, authorType, excerpt }`
  - `attachments`: `[{ id, name, mime, isImage, url }]` (`url` is relative, e.g. `v1/rooms/<id>/attachments/<attId>`)
  - `images`: `[{ id, name, url }]` (response images referenced by agents)
  - `steps`: `[{ id, toolName, state: "active" | "done" | "error", summary? }]`

### Additional HTTP API (v2)

| Method | Path | Body / query | Result |
|-|-|-|-|
| GET | `/v1/projects` | – | `{"projects":[{id,name,workspace}]}` |
| POST | `/v1/rooms` | `{"projectId"?:string\|null,"title"?:string}` | `{"room":Room}` |
| PATCH | `/v1/rooms/:id` | `{"title"?,"permissionMode"?,"agentId"?,"enabled"?}` | `{"room":Room}` |
| POST | `/v1/rooms/:id/attachments` | `{"name","mime","dataBase64"}` (≤ 5 MiB raw, ≤ 8 MiB body). UTF-8 code and text use `kind: "text"` and `mime: "text/plain"` on hosts with `roomActions`. | `{"attachment":{id,name,mime,isImage,url}}` (images only have a URL) |
| GET | `/v1/rooms/:id/attachments/:attachmentId` | – | Image bytes (`png\|jpeg\|webp\|gif`, `X-Content-Type-Options: nosniff`) |
| POST | `/v1/rooms/:id/messages` | `{"text","clientId","attachmentIds"?:[],"replyTo"?:{...}}` | `{"message":Message}` |
| GET | `/v1/memories` | `?scope=user\|project&projectId=<id>&query=<q>` | `{"memories":[...],"readOnly":bool}` |
| DELETE | `/v1/memories/:id` | `?scope=user\|project&projectId=<id>&rev=<n>` | `{"ok":true}` |
| GET | `/v1/assets/emoticons/:pack/:folder/:file` | – | Static emoticon/avatar image (`Cache-Control: public, max-age=604800`, path traversal blocked; `:pack` is `new`, with `classic` accepted as a legacy alias) |

### Additional SSE events (v2)

| type | data |
|-|-|
| `step.updated` | `{sessionId, agent, step:{id, toolName, state:"active"\|"done"\|"error", summary?}}` |
| `rooms.changed` | `{}` (client reloads `/v1/rooms`) |

### Security rules (v2)

- Image attachment uploads allow only `image/png`, `image/jpeg`, `image/webp`, `image/gif`, max 5 MB decoded bytes; stored through the same room attachment pipeline as desktop.
- Emoticon asset route serves only files inside `src/chat-icon/emoticons/` matching safe basename checks (no `..`, no symlinks outside root).
- Memory endpoints follow the same `readOnly` and `baseRev` conflict guards as desktop IPC.

### Server notes (v2, implemented in `src/remote/remote-bridge.js`)

- `GET /v1/rooms/:id` returns `{"room":Room}` with `agents`.
- Each `agents[]` item adds `avatarUrl` (`v1/assets/avatars/<gpt|claude|gemini|deepseek|exaone|nokryong|pepper|songyi>.png`).
- Emoticon items in `parts`/`emoticons` add `url` (`v1/assets/emoticons/new/<folder>/<file>.webp`). Resolve against the base URL like other relative paths.
- `turn.status` may include `label` (agent progress text).
- `step.updated.summary` is redacted and trimmed to 120 characters.
- Failed desktop checks (for example, a write mode without a workspace) return `409 {"error":"rejected","message":...}` with the same text the desktop shows.
- Agent response images (workspace images the desktop already verified and copied into the room) are sent as `images[]` with `url` `v1/rooms/:id/images/:imageId`; they are not repeated in `attachments`. User uploads stay in `attachments`.

## v3 Extensions (desktop parity)

All additions are backward compatible.

| Method | Path | Body / query | Result |
|-|-|-|-|
| GET | `/v1/usage` | – | `{"providers":[{id,label,remaining,stale}]}` (same rows as the desktop usage mini bar) |
| GET | `/v1/search` | `?q=<text>` (1–200 chars) | `{"results":[{sessionId,title,projectName,messageId,snippet,ts}]}` across all threads |
| GET | `/v1/rooms/:id/skills` | – | `{"skills":[{id,name,description,...}]}` |
| POST | `/v1/rooms/:id/messages` | adds `"skillIds"?:[...]` | selected skills apply like the desktop skill picker |
| GET | `/v1/rooms/:id/turns` | – | `{"turns":TurnState}` (current agents, queued messages, runs) |
| POST | `/v1/rooms/:id/turns/:turnId/cancel` | – | `{"ok":true}` cancels a queued turn |
| POST | `/v1/rooms/:id/interject` | – | Stops active turns and clears the queue. Use `turnSendNow` with a message ID for live delivery. |
| POST | `/v1/rooms/:id/discussion` | `{"agentIds"?:[...]}` | `{"ok":true}` starts a discussion |
| GET | `/v1/rooms/:id/traces` | `?offset=` | `{"traces":[{id,agentId,status,ts,count}]}` work records |
| GET | `/v1/rooms/:id/traces/:traceId` | `?offset=` | trace page (same shape agents receive) |
| PATCH | `/v1/rooms/:id` | `model`, `effort` with `agentId`, or a room-level `fastMode` boolean | The host validates the requested changes against its models and the thread's permissions before saving. |
| PATCH | `/v1/rooms/:id` | `{"agentId":"codex","autoApprove":true,"confirmAutoApprove":true}` | A separate, confirmed change for one agent. To disable, send `{"agentId":"codex","autoApprove":false}`. |

`GET /v1/rooms/:id` returns `room.providers` with the host's models and the supported reasoning levels for each model in `modelOptions[].efforts`. Each agent reports its effective `model` and `effort`, the saved `modelOverride` and `effortOverride`, and its auto-approval and fast mode state. An empty override inherits the app setting. The value `default` selects the CLI default.

The response also includes `agentSettings: {canEnableAutoApprove, fastMode: true}` next to `room`. These are capabilities for the requesting device. Clients should disable unavailable controls on older hosts. Only the host's local Remote access settings can grant a paired device permission to enable auto-approval. The permission starts off. The host checks the grant again when applying the change, requires a workspace-write thread, and rejects changes bundled with an approval toggle. Revoking the grant prevents future activation. To disable an existing setting, switch it off for that agent in the thread.

Clients with an older composer can send these single-line commands without attachments using the normal message endpoint on a 1.8.18 or later host. The response is a device-local system message. Commands are neither saved to the thread nor sent to a model.

| Command | Effect |
|-|-|
| `/remote-settings` or `/원격설정` | Show the current settings, supported choices and usage. |
| `/remote-settings codex model <id>` | Select a model and reset its reasoning override. Use `app` to inherit the app setting. |
| `/remote-settings codex effort high` | Request a supported reasoning level for the current model. |
| `/remote-settings fast on` | Enable fast mode for the thread. Use `off` to turn it off. |
| `/remote-settings codex auto on` | Request a warning and a single-use confirmation code. Use `off` to disable immediately. |
| `/remote-settings confirm <code>` | Confirm on the same device in the same unchanged thread within 60 seconds. |

| SSE type | data |
|-|-|
| `turns.updated` | `{sessionId, turns:TurnState}` |
| `usage.updated` | `{providers:[...]}` |

## v4 Desktop mirror (PC to PC)

v4 lets a desktop CodePet show another PC with its own desktop chat screen (`chat.html`). It forwards the same `chatApi` calls the desktop renderer already makes and runs them through the host's existing chat IPC handlers. The mobile app also uses v4 for supported room actions alongside v1–v3.

`GET /v1/health` adds `"desktopMirror": 4` when the host supports v4. The desktop PC switcher uses the same desktop layout for every peer. For older peers it loads data through the v1 API and disables actions that need v4, such as diff and file previews. Pairing opens in the desktop layout. With `hostActions: true`, Settings, Accounts and Usage show the target PC. Earlier hosts keep the local window fallback.

### Transport

The requesting PC's sidecar only forwards these two routes to a peer, in addition to `v1/*`:

| Method | Path | Body | Result |
|-|-|-|-|
| POST | `/pc/<host>/v4/invoke` | `{"method":"<chatApi name>","args":{...}}` | The handler's JSON reply, unchanged |
| POST | `/pc/<host>/v4/invoke?upload=1` | Same, `attachmentsAddPasted` only. Each record is `{name, base64}` | Larger body limit for image uploads |
| GET | `/pc/<host>/v4/events` | – | SSE stream. Each event is `data: {"channel":"chat:...","payload":{...}}` |

- **Auth:** the same bearer token as v1, checked again after the body is read so a device revoked mid-upload is rejected.
- **Unknown or blocked method:** `403 method_not_allowed`.
- **Malformed arguments:** `400 bad_arguments`.

### Allowlist

The allowlist lives in `src/remote/desktop-chat-contract.js` and is shared by the host bridge and the renderer adapter (`src/remote/remote-chat-api.js`).

- `methods` maps a `chatApi` name to an IPC channel and its argument names. Only these channels are callable.
- `events` lists the broadcast channels forwarded on `/v4/events`.
- `chat:run-event` forwards live steps as `{sessionId, agentId, runId, kind:"step", step:Step}`. When the reply is saved, `chat:message` and message history include its `steps` array.
- `unsupported` is exposed to the screen as `chatApi.pcTarget.unsupported`. The screen greys these controls out with "원격에서는 아직 지원하지 않아요".

| Group | Remote status |
|-|-|
| Threads, projects (rename, collapse, delete), sidebar, folders, archive, search | Allowed |
| Send, stop, interject, queue, discussion, approvals, permission mode, model and effort | Allowed |
| Memory list, correct, pin, delete; skills; work traces | Allowed |
| Changed files, diff, file list, search and preview | Allowed |
| Pasted or dropped attachments (bytes are uploaded) | Allowed |
| Folder pickers (`projectsCreate`, `projectsChooseFolder`, `workspaceChoose`) | Host management grant and a short-lived folder selection from the same device |
| Worktrees, desktop competition, Markdown transcript export | Available on hosts with `hostActions`. The requesting device saves the transcript |
| Applying hunks, diff comments | Requires a file listed on the requesting device and a current diff token for edits |
| Participant list, add, remove, set main, refresh providers, resume work | Allowed for paired devices using existing host accounts and profiles |
| Terminal, browser preview | Host management grant and a writable workspace |
| Host busy-message preferences, completion alerts and app update | Host management grant |
| Account registration, native window controls, opening external files on the host, `pathForFile` | Local only |

Hosts advertise `roomActions: true` on `/v1/health` for expanded room controls. The Android web client uses the same authenticated `/v4/invoke` methods for participant management, handoffs and `turnSendNow`. For a running recipient, peer mentions follow the recipient's busy-message setting. Accepted mentions appear in `steeredPeerMessageIds` on the run and saved reply. A rejected request remains queued, and a lost receipt never triggers an automatic second run.

For peer messages, a leading `[공유] @name` sends information only to a running agent that accepts steering. It never starts or queues a turn. A leading `[추가] @name` allows a distinct follow-up request within the same run. Ordinary mentions still call each recipient at most once per run.

### Host tools

`GET /v1/health` advertises `hostActions: true` independently of a device's permissions. Android and desktop share the `hostTools` method on `/v4/invoke`. Android also uses v4 for memory edits and pins, branching, archiving, diff review, comments and export.

- The host owner enables **PC 관리 및 터미널 허용** per paired device. It defaults to off and is independent of tool auto-approval. Status and aggregate usage are readable without the grant.
- Folder browsing and creation happen on the host. A selection expires after five minutes and can be used once. The client never opens a native host picker.
- Each device can operate one terminal or isolated browser at a time. Terminal polling acknowledges the last output sequence. Browser actions return a JPEG preview and URL. Close releases resources, and tools expire after 60 seconds without activity.
- The host accepts only the supported updater's advertised version after client confirmation. It checks for running work before installation. On restart clients use the existing reconnection flow.

### Host-side rules

- **Per-device context.** Each paired device has its own active thread, pending attachments and open file tool. One PC browsing a thread never changes what the host's own window shows.
- **Extra validation on top of the normal handlers:**
  - `send` text is limited to 16,000 characters.
  - `approvalRespond` accepts only `approve` or `deny`.
  - `agentConfigure` uses the same device grant, explicit confirmation and thread permission checks as the room PATCH endpoint. `setFastMode` applies to the requesting PC's selected thread.
  - Uploads take at most 10 files, each within the image size limit.
  - Threads that are read-only, or a store that is read-only, reject writes.
- **File tools.** The file tool reads only inside the active thread's workspace, through the same workspace file service the desktop uses. It opens after `activateWorkspaceTool` with `tab:"files"`. Only `null`, `changes`, `files` and `memory` tabs are accepted.
- **Event streams.** At most 4 streams per device.
  - A new stream starts with `{"channel":"snapshot","payload":{"approvals":[...]}}` so pending approvals survive reconnects.
  - A client that falls more than 1 MiB behind is disconnected and reloads its state.
  - After a successful thread or project change, the host also emits `chat:sessions-changed`.
