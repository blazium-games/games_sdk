// A console or TV game with no Blazium launcher: the game.blaze next to it says "mode": "standalone".
// The player signs in on a phone or computer with a short code; this sample prints the code and waits.
// A real game draws the code and the address on screen, and shows login_url as a QR code where it can.
#include "blazium/blazium_api.h"

#include <chrono>
#include <cstdio>
#include <string>
#include <thread>

static std::string field(const std::string &json, const std::string &key) {
	const std::string needle = "\"" + key + "\":\"";
	const size_t at = json.find(needle);
	if (at == std::string::npos) {
		return {};
	}
	const size_t from = at + needle.size();
	const size_t to = json.find('"', from);
	return to == std::string::npos ? std::string() : json.substr(from, to - from);
}

int main() {
	BlaziumErrMsg err{};
	if (BlaziumAPI_InitEx(&err) != k_EBlaziumAPIInitResult_OK) {
		std::printf("BlaziumAPI_InitEx failed: %s\n", err);
		return 1;
	}

	// Put back the saved session first. A console keeps it in its secure store; this sample keeps no copy.
	// const std::string saved = LoadFromSecureStore();
	// if (!saved.empty()) BlaziumAPI_RestoreSession(saved.c_str());

	if (!BlaziumUser()->BLoggedOn()) {
		BlaziumAPI_StartLogin();
		std::string shown;
		for (;;) {
			BlaziumAPI_RunCallbacks();
			const std::string state = BlaziumAPI_LoginState();
			const std::string now = field(state, "state");
			if (now == "waiting" && shown != "waiting") {
				shown = "waiting";
				std::printf("On your phone or computer, open %s and type the code %s\n",
						field(state, "verification_url").c_str(), field(state, "user_code").c_str());
				std::printf("Or open: %s\n", field(state, "login_url").c_str());
			} else if (now == "pending" && shown != "pending") {
				shown = "pending";
				std::printf("Your account has one step left on the website (%s). Finish it there.\n",
						field(state, "gate").c_str());
			} else if (now == "complete") {
				break;
			} else if (now == "failed" || now == "cancelled") {
				std::printf("Sign-in did not finish: %s\n", field(state, "error").c_str());
				BlaziumAPI_Shutdown();
				return 1;
			}
			std::this_thread::sleep_for(std::chrono::milliseconds(500));
		}
		// Save BlaziumAPI_ExportSession() to the secure store here. It is a password: never log it.
	}

	std::printf("logged_on=1 user=%s game=%s\n", BlaziumUser()->GetUsername(), BlaziumUser()->GetGameUid());

	// One session works for the game's other services: ask for a token per audience.
	const std::string sapi = BlaziumAPI_RequestToken("sapi");
	std::printf("sapi token ok=%s\n", sapi.find("\"ok\":true") != std::string::npos ? "yes" : "no");

	BlaziumAPI_Logout();
	BlaziumAPI_Shutdown();
	return 0;
}
