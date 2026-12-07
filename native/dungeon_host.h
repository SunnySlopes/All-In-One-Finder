#pragma once

#include <stdint.h>

#include <string>
#include <vector>

struct DungeonSpawnerHit {
    int x = 0;
    int y = 0;
    int z = 0;
    int xr = 0;
    int zr = 0;
    int mob = 0;    /* 0 skeleton 1 zombie 2 spider 3 cave_spider */
    int layer = 0;  /* 0 normal 1 deep */
    int source = 0; /* 0 dungeon 1 mineshaft */
};

struct DungeonHit {
    std::string seed;
    int x = 0;
    int y = 0;
    int z = 0;
    int xr = 0;
    int zr = 0;
    int mob = 0;
    int layer = 0;
    int source = 0;
    /* multi only */
    bool cluster = false;
    int links = 0;
    double originDistance = 0;
    std::vector<DungeonSpawnerHit> spawners;
};

struct DungeonStatus {
    bool running = false;
    bool done = false;
    bool paused = false;
    bool pausePending = false;
    bool tiled = false;
    int tileIndex = 0;
    int tileTotal = 0;
    int seedIndex = 0;
    int seedCount = 0;
    std::string error;
    std::vector<DungeonHit> hits;
};

struct DungeonRequest {
    std::vector<std::string> seeds;
    std::string version = "1.21.1";
    int minX = -512;
    int maxX = 512;
    int minZ = -512;
    int maxZ = 512;
    int threads = 0;
    int tileBlocks = 512;
    int mode = 0; /* 0 single, 1 multi */
    int minLinks = 2;
    bool allowSkeleton = true;
    bool allowZombie = true;
    bool allowSpider = true;
    bool allowCaveSpider = true;
    bool allowNormal = true;
    bool allowDeep = true;
    bool sourceDungeon = true;
    bool sourceMineshaft = true;
};

std::string dungeonStart(const DungeonRequest &request);
void dungeonPause();
void dungeonResume();
void dungeonStop();
DungeonStatus dungeonPoll();
std::vector<std::string> dungeonVersions();
