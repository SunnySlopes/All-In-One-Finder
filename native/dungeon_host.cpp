#include "dungeon_host.h"

#include "search_gate.h"

#include <minecraft_finders/dungeon.hpp>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <exception>
#include <mutex>
#include <new>
#include <thread>
#include <unordered_set>
#include <utility>
#include <vector>

namespace {

constexpr int kWorldMin = -30000000;
constexpr int kWorldMax = 30000000;
constexpr int64_t kMaxSpan = 60000001;
constexpr int kMaxHits = 5000;
constexpr int kDefaultTile = 512;

std::mutex gMu;
std::thread gThread;
DungeonStatus gStatus;
std::atomic_bool gPause{false};
std::atomic_bool gStop{false};
std::atomic_bool gPausePending{false};

uint64_t hitKey(int x, int y, int z)
{
    return (static_cast<uint64_t>(static_cast<uint32_t>(x)) << 42) ^
           (static_cast<uint64_t>(static_cast<uint32_t>(z)) << 20) ^
           static_cast<uint64_t>(static_cast<uint32_t>(y));
}

DungeonSpawnerHit toSpawner(const dungeon::Hit &hit)
{
    DungeonSpawnerHit out;
    out.x = hit.x;
    out.y = hit.y;
    out.z = hit.z;
    out.xr = hit.xr;
    out.zr = hit.zr;
    out.mob = static_cast<int>(hit.mob);
    out.layer = static_cast<int>(hit.layer);
    out.source = static_cast<int>(hit.source);
    return out;
}

DungeonHit toSingle(const dungeon::Hit &hit, const std::string &seed)
{
    DungeonHit out;
    out.seed = seed;
    out.x = hit.x;
    out.y = hit.y;
    out.z = hit.z;
    out.xr = hit.xr;
    out.zr = hit.zr;
    out.mob = static_cast<int>(hit.mob);
    out.layer = static_cast<int>(hit.layer);
    out.source = static_cast<int>(hit.source);
    out.cluster = false;
    return out;
}

DungeonHit toCluster(const dungeon::Cluster &cluster, const std::string &seed)
{
    DungeonHit out;
    out.seed = seed;
    out.x = cluster.x;
    out.y = cluster.y;
    out.z = cluster.z;
    out.cluster = true;
    out.links = cluster.links;
    out.originDistance = cluster.origin_distance;
    out.spawners.reserve(cluster.spawners.size());
    for (const dungeon::Hit &spawner : cluster.spawners) {
        out.spawners.push_back(toSpawner(spawner));
    }
    if (!cluster.spawners.empty()) {
        out.mob = static_cast<int>(cluster.spawners.front().mob);
        out.layer = static_cast<int>(cluster.spawners.front().layer);
        out.source = static_cast<int>(cluster.spawners.front().source);
    }
    return out;
}

dungeon::Options baseOptions(const DungeonRequest &request, const std::string &seed)
{
    dungeon::Options options;
    options.seed_text = seed;
    options.version = request.version;
    options.threads = request.threads;
    options.allow_skeleton = request.allowSkeleton;
    options.allow_zombie = request.allowZombie;
    options.allow_spider = request.allowSpider;
    options.allow_cave_spider = request.allowCaveSpider;
    options.allow_normal = request.allowNormal;
    options.allow_deep = request.allowDeep;
    options.source_dungeon = request.sourceDungeon;
    options.source_mineshaft = request.sourceMineshaft;
    options.tile_blocks = 0;
    options.cancel = &gStop;
    return options;
}

void waitIfPaused()
{
    while (gPause.load() && !gStop.load()) {
        gPausePending.store(false);
        {
            std::lock_guard<std::mutex> lock(gMu);
            gStatus.paused = true;
            gStatus.pausePending = false;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    {
        std::lock_guard<std::mutex> lock(gMu);
        gStatus.paused = false;
    }
}

/** Progress only — hits are published once after every tile finishes. */
void publishProgress(int tileIndex, int tileTotal)
{
    std::lock_guard<std::mutex> lock(gMu);
    gStatus.tileIndex = tileIndex;
    gStatus.tileTotal = tileTotal;
    gStatus.tiled = tileTotal > 1;
    gStatus.pausePending = gPausePending.load();
    gStatus.paused = gPause.load() && !gPausePending.load();
}

void job(DungeonRequest request)
{
    std::vector<DungeonHit> collected;
    std::unordered_set<uint64_t> seen;
    std::string error;

    int minX = request.minX, maxX = request.maxX, minZ = request.minZ, maxZ = request.maxZ;
    if (minX > maxX) std::swap(minX, maxX);
    if (minZ > maxZ) std::swap(minZ, maxZ);
    const int tile = request.tileBlocks > 0 ? request.tileBlocks : kDefaultTile;

    int tileTotal = 0;
    for (int x0 = minX; x0 <= maxX; x0 += tile) {
        for (int z0 = minZ; z0 <= maxZ; z0 += tile) ++tileTotal;
    }
    tileTotal = std::max(1, tileTotal * static_cast<int>(request.seeds.size()));

    int tileIndex = 0;
    try {
        for (size_t seedIndex = 0; seedIndex < request.seeds.size(); ++seedIndex) {
            if (gStop.load()) break;
            {
                std::lock_guard<std::mutex> lock(gMu);
                gStatus.seedIndex = static_cast<int>(seedIndex);
            }

            const std::string &seed = request.seeds[seedIndex];
            for (int x0 = minX; x0 <= maxX; x0 += tile) {
                for (int z0 = minZ; z0 <= maxZ; z0 += tile) {
                    if (gStop.load()) break;
                    if (gPause.load()) {
                        gPausePending.store(true);
                        {
                            std::lock_guard<std::mutex> lock(gMu);
                            gStatus.pausePending = true;
                        }
                    }
                    waitIfPaused();
                    if (gStop.load()) break;

                    const int coreX1 = x0;
                    const int coreX2 = std::min(maxX, x0 + tile - 1);
                    const int coreZ1 = z0;
                    const int coreZ2 = std::min(maxZ, z0 + tile - 1);

                    dungeon::Options part = baseOptions(request, seed);
                    if (request.mode == 1) {
                        const int halo = dungeon::kAfkSphereRadius;
                        part.min_x = std::max(minX, coreX1 - halo);
                        part.max_x = std::min(maxX, coreX2 + halo);
                        part.min_z = std::max(minZ, coreZ1 - halo);
                        part.max_z = std::min(maxZ, coreZ2 + halo);
                        auto clusters = dungeon::search_multi(part, request.minLinks);
                        for (const dungeon::Cluster &cluster : clusters) {
                            if (cluster.x < coreX1 || cluster.x > coreX2 ||
                                cluster.z < coreZ1 || cluster.z > coreZ2) {
                                continue;
                            }
                            const uint64_t key = hitKey(cluster.x, cluster.y, cluster.z) ^
                                                 (static_cast<uint64_t>(cluster.links) << 10);
                            if (!seen.insert(key).second) continue;
                            collected.push_back(toCluster(cluster, seed));
                        }
                    } else {
                        part.min_x = coreX1;
                        part.max_x = coreX2;
                        part.min_z = coreZ1;
                        part.max_z = coreZ2;
                        auto hits = dungeon::search(part);
                        for (const dungeon::Hit &hit : hits) {
                            if (!seen.insert(hitKey(hit.x, hit.y, hit.z)).second) continue;
                            collected.push_back(toSingle(hit, seed));
                        }
                    }

                    if (collected.size() > static_cast<size_t>(kMaxHits)) {
                        collected.resize(kMaxHits);
                    }
                    ++tileIndex;
                    publishProgress(tileIndex, tileTotal);
                }
            }
        }
    } catch (const std::bad_alloc &) {
        error = "out-of-memory";
    } catch (const std::exception &ex) {
        error = ex.what();
        if (error.empty()) error = "dungeon-start-failed";
    }

    if (gStop.load()) collected.clear();
    {
        std::lock_guard<std::mutex> lock(gMu);
        gStatus.hits = collected;
        gStatus.running = false;
        gStatus.done = true;
        gStatus.paused = false;
        gStatus.pausePending = false;
        gStatus.error = error;
        gStatus.tileIndex = tileIndex;
        gStatus.tileTotal = tileTotal;
        gStatus.tiled = tileTotal > 1;
    }
    searchGateRelease(SearchOwner::Dungeon);
}

/** Join a finished worker under gMu. Caller must hold gMu. Job never waits on gMu after
 *  clearing running, so this cannot deadlock with publishProgress. */
void joinFinishedThreadLocked()
{
    if (gStatus.running) return;
    if (!gThread.joinable()) return;
    gThread.join();
}

} // namespace

std::string dungeonStart(const DungeonRequest &request)
{
    if (request.seeds.empty()) return "no-seeds";
    if (request.version.empty()) return "unsupported-version";
    if (request.maxX < request.minX || request.maxZ < request.minZ) return "bad-bounds";
    const int64_t width = static_cast<int64_t>(request.maxX) - request.minX + 1;
    const int64_t height = static_cast<int64_t>(request.maxZ) - request.minZ + 1;
    if (width <= 0 || height <= 0) return "bad-bounds";
    if (width > kMaxSpan || height > kMaxSpan) return "area-too-large";
    if (request.minX < kWorldMin || request.maxX > kWorldMax ||
        request.minZ < kWorldMin || request.maxZ > kWorldMax) {
        return "area-too-large";
    }
    if (request.mode == 1 && request.minLinks < 2) return "bad-bounds";
    if (!request.sourceDungeon && !request.sourceMineshaft) return "bad-bounds";
    if (!request.allowSkeleton && !request.allowZombie &&
        !request.allowSpider && !request.allowCaveSpider) {
        return "bad-bounds";
    }

    try {
        dungeon::generation_for_version(request.version);
    } catch (...) {
        return "unsupported-version";
    }

    {
        std::lock_guard<std::mutex> lock(gMu);
        if (gStatus.running) return "busy";
        joinFinishedThreadLocked();
    }
    if (!searchGateAcquire(SearchOwner::Dungeon)) return "busy";

    gPause.store(false);
    gStop.store(false);
    gPausePending.store(false);
    try {
        std::lock_guard<std::mutex> lock(gMu);
        gStatus = {};
        gStatus.running = true;
        gStatus.seedCount = static_cast<int>(request.seeds.size());
        gThread = std::thread(job, request);
    } catch (const std::exception &) {
        {
            std::lock_guard<std::mutex> lock(gMu);
            gStatus = {};
        }
        searchGateRelease(SearchOwner::Dungeon);
        return "search-start-failed";
    }
    return "";
}

void dungeonPause()
{
    gPause.store(true);
    gPausePending.store(true);
}

void dungeonResume()
{
    gPause.store(false);
    gPausePending.store(false);
}

void dungeonStop()
{
    gStop.store(true);
    gPause.store(false);
    gPausePending.store(false);
}

DungeonStatus dungeonPoll()
{
    std::thread finished;
    DungeonStatus snap;
    {
        std::lock_guard<std::mutex> lock(gMu);
        if (!gStatus.running && gThread.joinable()) {
            finished = std::move(gThread);
        }
        snap.running = gStatus.running;
        snap.done = gStatus.done;
        snap.paused = gStatus.paused;
        snap.pausePending = gStatus.pausePending;
        snap.tiled = gStatus.tiled;
        snap.tileIndex = gStatus.tileIndex;
        snap.tileTotal = gStatus.tileTotal;
        snap.seedIndex = gStatus.seedIndex;
        snap.seedCount = gStatus.seedCount;
        snap.error = gStatus.error;
        snap.hits = gStatus.hits;
    }
    if (finished.joinable()) finished.join();
    return snap;
}

std::vector<std::string> dungeonVersions()
{
    return dungeon::versions();
}
