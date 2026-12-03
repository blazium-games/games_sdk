#include "blazium/blazium_api.h"

#include <cstdio>

int main() {
	BlaziumErrMsg err{};
	const EBlaziumAPIInitResult result = BlaziumAPI_InitEx(&err);
	if (result != k_EBlaziumAPIInitResult_OK) {
		std::printf("BlaziumAPI_InitEx failed: %d %s\n", static_cast<int>(result), err);
		return static_cast<int>(result);
	}
	if (!BlaziumUser()->BLoggedOn()) {
		std::printf("BlaziumAPI_InitEx returned OK without a logged-on user\n");
		BlaziumAPI_Shutdown();
		return 1;
	}
	BlaziumAPI_RunCallbacks();
	std::printf("logged_on=1 uid=%s name=%s user=%s game=%s\n",
			BlaziumUser()->GetUserUid(),
			BlaziumUser()->GetDisplayName(),
			BlaziumUser()->GetUsername(),
			BlaziumUser()->GetGameUid());
	BlaziumAPI_Shutdown();
	return 0;
}
