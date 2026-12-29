# Changelog

## Unreleased

- Windows and Linux games can opt in to contextual ads with `BlaziumAPI_AdsConfig`, `BlaziumAPI_AdsRequest`, `BlaziumAPI_AdsReport` and `BlaziumAPI_AdsFlush`. The game needs an Advertising App ID and a signed-in player. The SDK keeps media temporarily and drops queued events on sign-out.

- A saved answer to the consent question counts only for the choices it names. A choice that is missing in the file is a no. Before this, it took the default of the game. The library itself always saves all four choices.
- Web SDK 1.8.0: when the lobby server refuses a chat message, the game gets the new event `lobby.chat_rejected` with the id of the request. The player stays in the lobby. `lobby.message` still brings the same reply. Engine plugins can listen with `onLobbyChatRejected` without taking over the game's event callback.
- Web SDK 1.7.1: `lobby.forget` tells the lobby server that the player leaves. Before this it only closed the connection, so the seat stayed taken for some seconds and the next `lobby.create` or `lobby.join` was refused with `ALREADY_IN_LOBBY`. It also ends a create or join that still waits. The new event `lobby.closed` says that the lobby connection ended by itself.
- Web SDK 1.7.0: a browser game can make and join a lobby with `lobby.create` and `lobby.join`. Both wait for the lobby server's answer. `lobby.send`, `lobby.chat` and the other lobby calls then use that lobby.
- `BlaziumAPI_HoldSavedBugReports` holds the bug reports that wait on the device, and sends them again later with their old id. A game calls it before `BlaziumAPI_InitEx` when nothing may be sent, for example in a school. New reports are not held.
- A bug report that waits on the device longer than seven days is deleted at the next start also when a younger one waits in front of it and cannot be sent.
- Web SDK 1.6.3: a Scripted API call is sent again after a 504 only when our host sent it in place of a 503. Any other 504 can come after the script changed something, and a second try could change it twice.
- The texts about `BlaziumAPI_RequestToken("server")` say that it also works in a game started from the launcher, from launcher 0.2.71 on. The library itself did not change.
- Browser games can use `analytics.setConsentFromWindow` and `analytics.setScene`. The web SDK checks the saved notice version before it resumes play sessions.
- Play sessions for games on Windows and Linux. `BlaziumAPI_SetConsentForText` takes the player's answer and the number of the words that the player read. After a yes to text 2, the service keeps a record of each play session, and the SDK sends a sign of life once a minute with the scene from `BlaziumAPI_SetScene`. `BlaziumAPI_SetConsent` works as before and is never a yes to play sessions.
- A bug report names the play session only when the player said yes to usage events, and says so with `session_agreed`. Before this, a game without the launcher also named it in three cases: the game never asked, the player said no while the session was running, or the player agreed to script errors only.
- A bug report through the launcher keeps its id until it arrives, so a player who presses send twice makes one ticket. This needs a launcher that knows the id.
- `BlaziumAPI_SetUserDir` tells the launcher where the game keeps the player's files. A newer launcher takes the picture of a bug report only from there or from the temporary folder.
- `BlaziumAPI_ResetInstallId`, `BlaziumAPI_DeleteMyData` and a no also end the session id, so it does not tie an old install id to a new one.
- Settings and A/B tests for a group of players. When the service says that a game has them, `BlaziumAPI_FetchRemoteConfig` asks with a short-lived `events` token of the signed-in player. It does so only for a player who agreed to usage events. The values of a group are never saved, and they end after a sign-out, another sign-in or a no. An older launcher cannot give this token; the game then keeps the normal values.
- `BlaziumAPI_RequestToken` accepts `events`.
- `BlaziumAPI_RequestToken("server")` returns a new token each time. A dedicated server accepts a token once, and the same one came back until a minute before it expired (about nine minutes), so a player who joined a second server in that time was refused.
- A refused bug report stays refused in standalone mode. Only a player who does not have the game (code 4076) still reports without the account. Before this, every refusal of a signed-in report sent it again without the account. When the sign-in has ended, the answer is `not_logged_on` and nothing is sent; another call sends the report without an account.
- The same report sent again keeps its id until it arrives, so a player who presses send twice makes one ticket.
- Bug reports can wait for a connection. `BlaziumAPI_SaveBugReport` keeps a report that could not be sent, and `BlaziumAPI_RunCallbacks` sends it at the next start, after a sign-in, or after a report that arrived. At most five wait, for at most seven days, with a picture of up to 2 MiB. The file holds no token and no account id, and a player's report goes only with that player's account. `BlaziumAPI_SavedBugReports` counts them and `BlaziumAPI_ClearSavedBugReports` deletes them. Standalone games only.
- Remote config and A/B tests. `BlaziumAPI_FetchRemoteConfig` asks for the settings of the game in the background, and `BlaziumAPI_RemoteConfig` returns them. The last answer is kept for a start without network. A player who agreed to analytics can be in an A/B test, and each event then names the test and the version by itself. The install id is not sent with the question.
- Standalone mode sends bug reports. `BlaziumAPI_ReportBug` and `BlaziumAPI_ReportInGameBug` answered `standalone_unsupported` before. A signed-in player reports with their account, anybody else without one. Without a sign-in the report needs a build id (the argument, or `build_id` in `game.blaze`) and holds a picture of up to 2 MiB. The answer says whether the picture was sent. `BlaziumAPI_BugNotices` and `BlaziumAPI_AckBugNotices` work for a signed-in player.
- Each batch of analytics events says when it is sent (`sent_at`), so the service can correct the times of a computer whose clock is wrong. Before this, every event of such a computer was refused. A clock that is set forward while the game runs no longer deletes the events that wait, and one that is set back no longer holds back the next send.
- Linux: `libblazium_api.so` loads on systems with glibc 2.28 or newer, such as Ubuntu 20.04, Ubuntu 22.04 and Debian 12. Earlier releases needed glibc 2.38. The functions are the same.
- Linux: the SDK refuses a local host that has anonymous or writable executable memory, or installed code pages that were rewritten in memory, and checks the same host process again before every request it sends and every reply it accepts.
- Standalone mode no longer treats a session token as proof of who is signed in. A saved session (`"persist"`) or one passed to `BlaziumAPI_RestoreSession` is used only after the Blazium account service accepts that exact token. Offline, or on any refusal, the player stays signed out and the saved copy is removed.

## 2.2.0

- Sign-in without a launcher. A game whose `game.blaze` says `"mode": "standalone"` can sign a player in itself: `BlaziumAPI_StartLogin`, `BlaziumAPI_LoginState`, `BlaziumAPI_CancelLogin`, `BlaziumAPI_Logout`. The player finishes on the blazium.games sign-in page with a link, a QR code or a short code.
- `BlaziumAPI_ExportSession` and `BlaziumAPI_RestoreSession` keep a session in a platform secure store. `game.blaze` `"persist"` chooses whether the SDK keeps its own copy.
- `BlaziumGameServer_VerifyPlayer` lets a dedicated server or backend check a player from the `"server"` token, with the game's server key and no host.
- `BlaziumAPI_RunCallbacks` renews the session before it expires.
- New sample: `gamesexample/standalone_client_main.cpp`, a console or TV sign-in with a code.
- Launcher-run games behave as before. A host that is too old for these calls answers `host_too_old`.
