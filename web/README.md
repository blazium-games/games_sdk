# Web bridge and JS/TS SDK

A browser game talks to Blazium through `window.Blazium`. On the play origin (`https://GAME_UID.play.blazium.online`) the player inserts `<script src="/blazium-sdk.js"></script>` before the game, along with `<meta name="blazium-session-id">` and `<meta name="blazium-build-id">`. That file is [`blazium-sdk.js`](blazium-sdk.js) in this directory. Leave it out of the game zip: the play page already loads it, and the play origin only allows that same-origin script.

A local preview has no host page. `window.Blazium` is missing until you load this file yourself, and host calls then return `NO_HOST`. The same game should keep running. [games_phaser](https://github.com/blazium-games/games_phaser) is the Phaser wrapper; this directory also ships the plain JavaScript and TypeScript package `@blazium-games/web` (`index.mjs`, `index.cjs`, `index.d.ts`) for games with no engine.

Leave `blazium-sdk.js` out of the zip. A `web` or `phaser` pack may call only `https` and `wss` Blazium hosts. Do not read the play session. It stays in the `HttpOnly` cookie, and the document does not contain it. A lobby or Scripted API token from `/blazium/token` is not that session. A plain page is `web` / `"1"` / `custom`.

The play origin serves a new copy only after `games_player` ships the same bytes. When this file's behavior changes, set `VERSION` here and `sdkVersion` in `games_player` to the same string.

## Plain JavaScript / TypeScript package

```ts
import { analytics, lifecycle } from '@blazium-games/web';

await lifecycle.ready();
await analytics.configure({
  app_id: 'GAME_UID',
  build_id: 'BUILD_UID',
  app_version: '1.0.0',
});
await analytics.startSession();
await analytics.levelStart({ level: '1-1', world: 'forest' });
await analytics.levelComplete({ level: '1-1', score: 420, seconds: 32 });
```

## Analytics, sessions, queue and signed-out players

Analytics calls queue in IndexedDB (`blazium_analytics_v1`) with bounded size and age limits, dropping free events before sessions and purchases when full. Signed-out, embedded, and shared plays send directly to `POST https://api.blazium.online/api/v1/public/events` with `X-App-Id` and `X-Build-Id` headers and `partial: true` (no sign-in required).

- **Tab close and hidden tabs** use `fetch(..., { keepalive: true })` on `visibilitychange` (hidden) and `pagehide`, capped at 64 KiB. If the browser cannot start the request, the events stay queued for retry with their original IDs. Retrying after a reload requires persistent storage.
- **Reports turned off:** when the service answers 403 with code 4033, the SDK empties its queue and sends nothing more until the page is loaded again. Event calls answer `{ queued: false, reason: 'reporting_off' }`, and `analytics.flush` answers `FEATURE_OFF`.
- **Sessions:** `session_id` is shared with the play page's `<meta name="blazium-session-id">` and heartbeat. Returning after a pause longer than 30 minutes ends the old session and starts a new one. Unclosed previous sessions emit a recovery `session_end` at the next start.
- **Blocked storage:** When running in a sandboxed or storage-blocked iframe, the SDK sends immediately with `anonymous: true` and no `install_id`, without writing storage.
- **Test mode:** While you develop, call `analytics.configure({ editor_test: true })`. Each event is sent at once, marked as a test so it never counts as a player, and the browser console shows what the service said, such as `[Blazium test] level_complete: accepted, but level_complete has no field scroe. Did you mean score?` It is off by default, because a page cannot tell your computer from a player's: apps such as Capacitor also run on `localhost`. Leave it out of the build that players get. `player.event` is not covered.
- **Consent:** Call `analytics.configure({ require_consent: true })` to hold storage and network delivery until `analytics.setConsent(true)`. Calling `analytics.setConsent(false)` or `analytics.deleteMyData()` empties the queue and deletes the saved `install_id`.
- **Launches that count for the store:** On a Blazium play page, the launch events of a signed-in player who agreed to analytics are sent with a short-lived proof of the sign-in, so they count for the launch health on the store page. Agreed means `analytics.setConsent(true)`. Record the launch yourself when your first screen is up: `analytics.track({ name: 'boot_ok', fields: { ms: Math.round(performance.now()) } })`. For everyone else nothing changes.

## Calls

`window.Blazium` exposes `version`, `godotCall(method, paramsJson, callback)`, `godotOnEvent(callback)`, `getInitDataJson()`, and `getServerNowMs()`. `paramsJson` is a JSON string or an object. The callback receives one JSON string:

```javascript
Blazium.godotCall('lifecycle.ready', '{}', function (json) {
  var result = JSON.parse(json);
  if (!result.ok) return;
});

Blazium.godotOnEvent(function (name, json) {
  var data = JSON.parse(json);
});
```

A result is `{ ok: true, data }` or `{ ok: false, error: { code, message, retryable, details } }`.

| Method | What it does |
| --- | --- |
| `lifecycle.ready` | Tell the host the game can take calls. |
| `lifecycle.gameplayStart` | Start a play session. `mode` is a string. |
| `lifecycle.gameplayStop` | End that session. |
| `auth.getState` | `{ signed_in, guest }`, plus `user_id`, `display_name`, `avatar_url`, and `username` when the play session has them, and `game_uid` when init has it. |
| `auth.promptSignIn` | Ask the store page to sign the player in. `reason` is a string. Returns `NO_HOST` outside the frame. |
| `auth.logout` | End the play session and clear the cached tokens. |
| `host.requestFullscreen` | Ask the store page to enter or leave fullscreen. `on` defaults to true. Returns `NO_HOST` outside the frame. |
| `time.now` | `{ server_now_ms }`. `getServerNowMs()` returns the same clock. |
| `sapi.call` | Call one Scripted API logic. `logic` is the route name. `method` is `GET`, `POST`, `PUT`, `PATCH`, or `DELETE` (default `POST`). `action`, `body`, `query`, `channel`, `build_id`, `anonymous`, and `idempotency_key` are optional. A 429 or 503 is tried again up to three times with the same key. Another 5xx answer is not, because the script may already have changed something. |
| `lobby.config` | The lobby settings from the play session, plus `ice_available`. |
| `lobby.token` | A short-lived lobby token. A guest gets `AUTH_REQUIRED`. |
| `lobby.iceServers` | Relay servers. `session_id` is optional. Discord and Telegram return `NOT_SUPPORTED`. |
| `lobby.forget` | Leave the lobby, and drop the cached lobby token, relay list, and lobby socket. A `lobby.create` or `lobby.join` that still waits ends with `NETWORK`. |
| `lobby.create` | Make a lobby and enter it. All of `name`, `password`, `max_players`, `sealed` and `tags` are optional. The answer comes from the lobby server and holds `lobby_id`. It can take 30 seconds while the lobby script loads. |
| `lobby.join` | Join a lobby. `lobby_id`, and `password` if it has one. The answer comes from the lobby server. It can take 30 seconds while the lobby script loads. With `retryable`, try again later. `FEATURE_OFF` means that lobbies are off for the game, and `AUTH_REQUIRED` that the player is a guest, is not signed in, or does not have the game. |
| `lobby.send` | Send a lobby action. `action_id` and `params`. |
| `lobby.start` | Send the `start_game` action. |
| `lobby.ready` | Send the `ready` action. `ready` defaults to true. |
| `lobby.kick` | Send the `kick` action. `peer_id` is the player to remove. |
| `lobby.chat` | Send a lobby chat message. `message` is at most 256 characters. Success means the page sent the request. The server can still refuse it. |
| `lobby.data` | Read lobby `public_data` and `tags`. `keys` is optional. |
| `bugs.report` | File a bug through `POST /blazium/bug`. |
| `bugs.notices` | List bug notices for this play session. |
| `bugs.ack` | Acknowledge bug notices. `uids` is the list. |
| `patches.notices` | List the newest unacknowledged patch notice. |
| `patches.ack` | Acknowledge patch notices. `uids` is the list. |
| `player.ownership` | Read ownership for this game. |
| `player.progress` | Read achievements and stats. |
| `player.achievement` | Unlock an achievement. `slug` is the id. |
| `player.stat` | Set a stat. `slug` and `value`. |
| `player.event` | Record one signed-in progress event. |
| `player.events` | Record a signed-in batch. The SDK generates a missing `request_id`. For partial batches containing only launch milestones, it sets `launch_batch` and fills missing build IDs from the batch or the running game. |
| `player.transfer` | Move items to Steam. |
| `chat.token` | A short-lived chat password for this player. |
| `analytics.configure` | Configure `app_id`, `build_id`, versions, consent and queue bounds. |
| `analytics.track` | Record a custom event `{ name, fields }`. |
| `analytics.levelStart` | Record `level_start` (`level` required; auto-tracks per-level `attempt`). |
| `analytics.levelComplete` | Record `level_complete` (`level` required). |
| `analytics.levelFail` | Record `level_fail` (`level` required). |
| `analytics.currencyEarned` | Record `currency_earned` (`currency`, `amount > 0`). |
| `analytics.currencySpent` | Record `currency_spent` (`currency`, `amount > 0`). |
| `analytics.itemAcquired` | Record `item_acquired` (`item_id` required). |
| `analytics.itemUsed` | Record `item_used` (`item_id` required). |
| `analytics.matchStart` | Record `match_start`. |
| `analytics.matchEnd` | Record `match_end`. |
| `analytics.tutorialStep` | Record `tutorial_step` (`step` required). |
| `analytics.uiAction` | Record `ui_action` (`name` required). |
| `analytics.purchase` | Record `purchase` (`currency` ISO code, positive integer `amount` cents, `item_id`). |
| `analytics.adEvent` | Record `ad_event` (`action`, `ad_type`; alias `analytics.ad`). |
| `analytics.errorEvent` | Record `error_event` (`severity`, `message`; alias `analytics.error`). |
| `analytics.screen` | Update current screen context and record `ui_action` `screen_view`. |
| `analytics.setGlobalFields` | Set up to 3 custom fields attached to all events. |
| `analytics.setPlayerGroup` | Set the player's group / `test_version`. |
| `analytics.startSession` | Start a session and share its `session_id` with the play page. |
| `analytics.endSession` | End the session and record `session_end` with visible `seconds`. |
| `analytics.setConsent` | Persist consent; `false` empties the queue and deletes the saved `install_id`. |
| `analytics.flush` | Send queued events now (`{ keepalive: true }` uses the 64 KiB keepalive path). |
| `analytics.resetInstallId` | Rotate the saved random `install_id`. |
| `analytics.deleteMyData` | Clear the local queue and state, delete `install_id`, and decline consent. |
| `analytics.getState` | Return current session, consent, storage availability and queue stats. |

`hub`, `daily`, `wheel`, `chests`, `quests`, `leaderboards`, `economy`, `lives`, `meta`, and `cloudSave` are Scripted API routes, called as `namespace.action`. `status`, `bootstrap`, `get`, and `list` are `GET`. Every other action is `POST`. `cloudSave` calls the `profile` route. `social.setPresence` is the social method a page can call. Any other `social` name returns `NOT_SUPPORTED`, and so do `ads`, `commerce`, and `ugc`. A browser game still cannot call dedicated-server methods or mint-key item methods. Mini-game and pixel packs have no `window.Blazium`; those calls stay `NO_HOST`. Discord and Telegram still return `NOT_SUPPORTED` for `lobby.iceServers`. The lobby socket uses the Discord proxy host when the page is a Discord activity.

## Events

When `lobby.chat` succeeds, keep `data.request_id`. A later refusal with `CHAT_REJECTED` raises `lobby.chat_rejected` with `{ request_id, code, message }` for that request. The player stays in the lobby. The raw reply still arrives through `lobby.message` for compatibility. Use one of the two events to display the refusal. The page tracks the last 64 unanswered chat requests on that connection.

Engine adapters can listen without replacing the game's event callback. Check that `typeof window.Blazium.onLobbyChatRejected === "function"`, then call `const unsubscribe = window.Blazium.onLobbyChatRejected(fn)`. Before sending chat, register `fn` to receive the same fields as an object, not a JSON string. Call `unsubscribe()` when leaving the scene. Older pages still return refusals through `lobby.message`.

`godotOnEvent` receives `(name, json)`. The names a game sees include `ready`, `auth.changed`, `lobby.credentials_invalidated`, `lobby.message` (what the lobby server sent), `lobby.chat_rejected`, `lobby.closed` (the lobby connection ended by itself), `wallet.updated`, `focus.gained`, `focus.lost`, `lifecycle.visible`, `lifecycle.hidden`, `net.online`, `net.offline`, `overlay.changed`, `launch.intent`, `audio.host_mute`, and `lifecycle.fullscreen`. `getInitDataJson()` is the init payload the host sent, or `{}` before it arrives.
