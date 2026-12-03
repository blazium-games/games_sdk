// blazium_api_flat.h — C exports implemented by blazium_api64.dll / libblazium_api.so.
#pragma once

#include "blazium_api_common.h"

S_API EBlaziumAPIInitResult S_CALLTYPE BlaziumAPI_InitFlat(BlaziumErrMsg *p_out_err_msg);
S_API void S_CALLTYPE BlaziumAPI_Shutdown();
S_API void S_CALLTYPE BlaziumAPI_RunCallbacks();
// 1 when the host is reached again, 0 when a call drops the pipe. Pointers from the flat API stay valid across the last eight calls on the same thread.
S_API void S_CALLTYPE BlaziumAPI_SetConnectionCallback(void (*fn)(int connected));
// 0 when the signed-in user is gone, 1 when a different user is signed in after a host restart.
S_API void S_CALLTYPE BlaziumAPI_SetUserChangedCallback(void (*fn)(int logged_on));

S_API int S_CALLTYPE BlaziumAPI_IBlaziumUser_BLoggedOn();
S_API const char *S_CALLTYPE BlaziumAPI_IBlaziumUser_GetUserUid();
S_API const char *S_CALLTYPE BlaziumAPI_IBlaziumUser_GetDisplayName();
S_API const char *S_CALLTYPE BlaziumAPI_IBlaziumUser_GetAvatarUrl();
S_API const char *S_CALLTYPE BlaziumAPI_IBlaziumUser_GetUsername();
S_API const char *S_CALLTYPE BlaziumAPI_IBlaziumUser_GetGameUid();

S_API EBlaziumAPIInitResult S_CALLTYPE BlaziumGameServer_InitFlat(uint16_t game_port, const char *version, BlaziumErrMsg *p_out_err_msg);
S_API void S_CALLTYPE BlaziumGameServer_Shutdown();
S_API void S_CALLTYPE BlaziumGameServer_RunCallbacks();
S_API int S_CALLTYPE BlaziumGameServer_LogOn();
S_API void S_CALLTYPE BlaziumGameServer_LogOff();
S_API int S_CALLTYPE BlaziumGameServer_BLoggedOn();
S_API const char *S_CALLTYPE BlaziumGameServer_GetServerId();

S_API const char *S_CALLTYPE BlaziumAPI_CreateLobby(const char *lobby_type);
S_API const char *S_CALLTYPE BlaziumAPI_JoinLobby(const char *lobby_id);
S_API const char *S_CALLTYPE BlaziumAPI_LobbyStatus(const char *lobby_id);
S_API const char *S_CALLTYPE BlaziumAPI_FetchIce(const char *session_id);
S_API const char *S_CALLTYPE BlaziumAPI_LobbySeat();
S_API const char *S_CALLTYPE BlaziumAPI_LeaveLobby();
S_API const char *S_CALLTYPE BlaziumAPI_SignInWithSteamTicket(const char *ticket);
S_API const char *S_CALLTYPE BlaziumAPI_GetSteamId();
S_API const char *S_CALLTYPE BlaziumAPI_GetSteamExpires();
S_API const char *S_CALLTYPE BlaziumAPI_ReportBug(const char *message, const char *client_version, const char *os_name, const char *arch, const char *log_text);
S_API const char *S_CALLTYPE BlaziumAPI_ReportInGameBug(const char *message, const char *client_version, const char *os_name, const char *arch, const char *log_text, const char *build_id, const char *screenshot_path);
S_API const char *S_CALLTYPE BlaziumAPI_BugNotices();
S_API const char *S_CALLTYPE BlaziumAPI_AckBugNotices(const char *uids_json);
// Edition and DLC ownership come from blazium_ownership_verify's statement fields
// after it accepts user, game, expiry, and sig under the game server key.
S_API const char *S_CALLTYPE BlaziumAPI_Ownership(const char *edition, const char *listing_uid);
S_API const char *S_CALLTYPE BlaziumAPI_UnlockAchievement(const char *slug);
S_API const char *S_CALLTYPE BlaziumAPI_SetStat(const char *slug, int64_t value);
S_API const char *S_CALLTYPE BlaziumAPI_RecordEvent(const char *name);
S_API const char *S_CALLTYPE BlaziumAPI_RecordStandardEvents(const char *build_id, const char *device_uid);
S_API const char *S_CALLTYPE BlaziumAPI_Progress();
S_API const char *S_CALLTYPE BlaziumAPI_SetPresence(const char *status);
S_API const char *S_CALLTYPE BlaziumAPI_PatchNotices();
S_API const char *S_CALLTYPE BlaziumAPI_AckPatchNotices(const char *uids_json);
S_API const char *S_CALLTYPE BlaziumAPI_TransferItem(const char *item_ids_json, int64_t itemdef_id, int64_t count, const char *direction, const char *request_id);
S_API const char *S_CALLTYPE BlaziumAPI_SocketItem(const char *parent_id, const char *child_id, int64_t index, const char *request_id);
S_API const char *S_CALLTYPE BlaziumAPI_UnsocketItem(const char *child_id, const char *request_id);
S_API const char *S_CALLTYPE BlaziumAPI_SetItemStats(const char *item_id, const char *stats_json, const char *request_id);
S_API const char *S_CALLTYPE BlaziumAPI_UseItem(const char *item_id, const char *request_id);
S_API const char *S_CALLTYPE BlaziumGameServer_UnlockAchievement(const char *server_key, const char *user_uid, const char *slug);
S_API const char *S_CALLTYPE BlaziumGameServer_SetStat(const char *server_key, const char *user_uid, const char *slug, int64_t value);
S_API const char *S_CALLTYPE BlaziumGameServer_RecordEvent(const char *server_key, const char *user_uid, const char *name);
S_API const char *S_CALLTYPE BlaziumAPI_ServerProgressRead(const char *server_key, const char *user_uid);
