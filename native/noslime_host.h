#pragma once

#include <stdint.h>

#include <string>
#include <vector>

struct NoSlimeHit {
    int64_t seed = 0;
    int x = 0;
    int z = 0;
    int area = 0;
    int slime = 0;
    int chunks = 0;
    int avoidX = 0;
    int avoidY = 0;
};

struct NoSlimeStatus {
    bool running = false;
    bool done = false;
    bool paused = false;
    int stage = 0;
    int64_t current = 0;
    int64_t total = 0;
    int64_t elapsedMs = 0;
    int seedIndex = 0;
    int seedCount = 0;
    std::string error;
    std::vector<NoSlimeHit> hits;
};

struct NoSlimeRequest {
    int mc = 0;
    int threads = 1;
    int biomeY = -63;
    int minArea = 0;
    int maxResults = 100;
    int candidateLimit = 0;
    int minX = 0;
    int maxX = 0;
    int minZ = 0;
    int maxZ = 0;
    /* Region geometry: outer==0 => NOSLIME_RING_OUTER (128). */
    int outer = 0;
    int outerSquare = 0;
    int excludeInner = 1;
    std::vector<int32_t> avoidIds;
    std::vector<int64_t> seeds;
};

struct NoSlimeBiomeInfo {
    int32_t id = 0;
    std::string name;
};

std::string noslimeStart(const NoSlimeRequest &request);
void noslimePause();
void noslimeResume();
void noslimeStop();
NoSlimeStatus noslimePoll();
std::vector<NoSlimeBiomeInfo> noslimeListBiomes(int mc);
