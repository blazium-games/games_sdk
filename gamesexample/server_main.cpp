#include "blazium/blazium_gameserver.h"

#include <cstdio>

int main() {
	BlaziumErrMsg err{};
	const EBlaziumAPIInitResult result = BlaziumGameServer_InitEx(27015, "1.0.0", &err);
	if (result != k_EBlaziumAPIInitResult_OK) {
		std::printf("BlaziumGameServer_InitEx failed: %d %s\n", static_cast<int>(result), err);
		return static_cast<int>(result);
	}
	const bool logged = BlaziumGameServer()->LogOn();
	std::printf("server_logged_on=%d id=%s\n", logged ? 1 : 0, BlaziumGameServer()->GetServerId());
	BlaziumGameServer_Shutdown();
	return logged ? 0 : 1;
}
