# Changelog

## Unreleased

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
