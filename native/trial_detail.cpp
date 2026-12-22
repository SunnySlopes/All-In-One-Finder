#include "trial_detail.h"

#include "cubiomes/biomes.h"

#include "loots/loot.h"
#include "loots/trial_chambers.h"

#include <mutex>
#include <unordered_map>

namespace {

/** Pottery sherd bit for a trial-chamber decorated-pot template, or 0. */
unsigned potSherdBit(const std::string &templateName)
{
    // The 26.x template NBT only encodes the pattern in the template name; the
    // pots themselves share the `pots/trial_chambers/corridor` loot table.
    if (templateName.find("trial_chambers/decor/flow_pot") != std::string::npos)
        return loots::LootSherd_Flow;
    if (templateName.find("trial_chambers/decor/guster_pot") != std::string::npos)
        return loots::LootSherd_Guster;
    if (templateName.find("trial_chambers/decor/scrape_pot") != std::string::npos)
        return loots::LootSherd_Scrape;
    return 0;
}

/** Cached chamber details are tiny (~10 frames); 1024 entries cap the map session. */
constexpr size_t kMaxCachedChambers = 1024;

std::mutex gMu;
std::unordered_map<uint64_t, TrialChamberInfo> gCache;
int gCacheMc = -1;
uint64_t gCacheSeed = 0;

int floorDiv(int x, int d)
{
    int q = x / d;
    return q - (x % d < 0);
}

uint64_t cacheKey(int chunkX, int chunkZ)
{
    return (static_cast<uint64_t>(static_cast<uint32_t>(chunkX)) << 32)
        | static_cast<uint32_t>(chunkZ);
}

TrialChamberInfo computeChamber(int mc, uint64_t seed, int chunkX, int chunkZ)
{
    TrialChamberInfo detail;
    detail.chunkX = chunkX;
    detail.chunkZ = chunkZ;

    loots::TrialChamberOverlay overlay;
    if (!loots::trialChamberOverlay(mc, seed, chunkX, chunkZ, overlay))
        return detail;

    detail.exists = overlay.exists;
    detail.pieces = overlay.pieces;
    detail.bounds = overlay.bounds;

    detail.frames.reserve(overlay.frames.size());
    for (const loots::TrialHostRoom &room : overlay.frames) {
        TrialFrame frame;
        frame.box = room.box;
        frame.spawners = room.spawners;
        frame.slowSpawners = room.slowSpawners;
        detail.frames.push_back(frame);
    }

    detail.spawners.reserve(overlay.spawners.size());
    for (const loots::TrialSpawner &spawner : overlay.spawners)
        detail.spawners.push_back({spawner.x, spawner.y, spawner.z, spawner.slow});

    // Creator music boxes and pottery sherds: only decorated pots whose
    // `pots/trial_chambers/corridor` roll yields `music_disc_creator_music_box`
    // (undecorated pots) or whose template carries a sherd pattern
    // (flow/guster/scrape). Positions and LootTableSeeds are replayed exactly by
    // loots (verified against the 26.3 server oracle).
    for (const loots::TrialPot &pot : overlay.pots) {
        const unsigned sherd = potSherdBit(pot.templateName);
        const loots::ChestReward reward =
            loots::evaluateChest(pot.lootTable.c_str(), pot.lootSeed, mc);
        const bool creator = reward.evaluated &&
                             reward.hasDisc(loots::LootDisc_CreatorMusicBox);
        if (!creator && sherd == 0) continue;
        TrialCreatorPot entry;
        entry.x = pot.x;
        entry.y = pot.y;
        entry.z = pot.z;
        entry.lootSeed = pot.lootSeed;
        entry.sherdBits = sherd;
        entry.creator = creator;
        detail.pots.push_back(entry);
    }
    return detail;
}

} // namespace

int trialGenerationForMc(int mc)
{
    // Keep the host-facing generation ids used by the previous trial layout
    // cache key: 1 = 1.21/1.21.1, 2 = 1.21.2–26.2, 3 = 26.3+. The actual
    // layout/climate selection now lives in loots::trialChamberGeneration.
    if (mc < MC_1_21_1) return 0;
    if (mc <= MC_1_21_1) return 1;
    if (mc >= MC_26_3) return 3;
    return 2;
}

std::vector<TrialChamberInfo> trialChambers(int mc, uint64_t seed,
                                            const std::vector<std::pair<int, int> > &chambers)
{
    std::vector<TrialChamberInfo> out;
    if (trialGenerationForMc(mc) == 0 || chambers.empty()) return out;

    std::lock_guard<std::mutex> lock(gMu);
    if (gCacheMc != mc || gCacheSeed != seed) {
        gCache.clear();
        gCacheMc = mc;
        gCacheSeed = seed;
    }

    out.reserve(chambers.size());
    for (const auto &position : chambers) {
        const int chunkX = floorDiv(position.first, 16);
        const int chunkZ = floorDiv(position.second, 16);
        const uint64_t key = cacheKey(chunkX, chunkZ);
        auto found = gCache.find(key);
        if (found == gCache.end()) {
            if (gCache.size() >= kMaxCachedChambers) gCache.clear();
            found = gCache.emplace(key, computeChamber(mc, seed, chunkX, chunkZ)).first;
        }
        TrialChamberInfo detail = found->second;
        detail.x = position.first;
        detail.z = position.second;
        out.push_back(std::move(detail));
    }
    return out;
}
