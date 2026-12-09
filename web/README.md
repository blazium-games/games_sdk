# Web bridge

A browser game talks to Blazium through `window.Blazium`. On the play origin (`https://GAME_UID.play.blazium.online`) the player inserts `<script src="/blazium-sdk.js"></script>` before the game. That file is [`blazium-sdk.js`](blazium-sdk.js) in this directory. Leave it out of the game zip: the play page already loads it, and the play origin only allows that same-origin script.

A local preview has no host page. `window.Blazium` is missing until you load this file yourself, and host calls then return `NO_HOST`. The same game should keep running. [games_phaser](https://github.com/blazium-games/games_phaser) is the worked example of that wrapper.

Leave `blazium-sdk.js` out of the zip. A `web` or `phaser` pack may call only `https` and `wss` Blazium hosts. Do not read the play session. It stays in the `HttpOnly` cookie, and the document does not contain it. A lobby or Scripted API token from `/blazium/token` is not that session. A plain page is `web` / `"1"` / `custom`.

The play origin serves a new copy only after `games_player` ships the same bytes. When this file's behavior changes, set `VERSION` here and `sdkVersion` in `games_player` to the same string.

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
| `auth.getState` | `{ signed_in, guest }`, plus `user_id` when someone is signed in. |
| `auth.promptSignIn` | Ask the store page to sign the player in. `reason` is a string. Returns `NO_HOST` outside the frame. |
| `host.requestFullscreen` | Ask the store page to enter or leave fullscreen. `on` defaults to true. Returns `NO_HOST` outside the frame. |
| `time.now` | `{ server_now_ms }`. `getServerNowMs()` returns the same clock. |
| `sapi.call` | Call one Scripted API logic. `logic` is the route name. `method` is `GET`, `POST`, `PUT`, `PATCH`, or `DELETE` (default `POST`). `action`, `body`, `query`, `channel`, `build_id`, `anonymous`, and `idempotency_key` are optional. |
| `lobby.config` | The lobby settings from the play session, plus `ice_available`. |
| `lobby.token` | A short-lived lobby token. A guest gets `AUTH_REQUIRED`. |
| `lobby.iceServers` | Relay servers. `session_id` is optional. Discord and Telegram return `NOT_SUPPORTED`. |
| `lobby.forget` | Drop the cached lobby token and relay list. |

`hub`, `daily`, `wheel`, `chests`, `quests`, `leaderboards`, `economy`, `lives`, `meta`, and `cloudSave` are Scripted API routes, called as `namespace.action`. `status`, `bootstrap`, `get`, and `list` are `GET`. Every other action is `POST`. `cloudSave` calls the `profile` route. `social.setPresence` is the social method a page can call. Any other `social` name returns `NOT_SUPPORTED`, and so do `ads`, `commerce`, and `ugc`.

## Events

`godotOnEvent` receives `(name, json)`. The names a game sees include `ready`, `auth.changed`, `lobby.credentials_invalidated`, `wallet.updated`, `focus.gained`, `focus.lost`, `lifecycle.visible`, `lifecycle.hidden`, `net.online`, `net.offline`, `overlay.changed`, `launch.intent`, `audio.host_mute`, and `lifecycle.fullscreen`. `getInitDataJson()` is the init payload the host sent, or `{}` before it arrives.
