#include "noslime_host.h"

#include "noslimefinder/base.h"
#include "search_gate.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <mutex>
#include <thread>
#include <vector>

namespace {

constexpr int kWorldMin = -30000000;
constexpr int kWorldMax = 30000000;
constexpr int64_t kMaxSpan = 60000001;
constexpr int kMaxThreads = 256;
/** Per-seed engine / request.maxResults upper bound. */
constexpr int kMaxResults = 1000;
/** Multi-seed global keep: sort by area desc, keep top N. */
constexpr int kGlobalTop = 100;

std::mutex gMu;
std::thread gThread;
NoSlimeStatus gStatus;
std::atomic<bool> gPause{false};
std::atomic<bool> gStop{false};

int64_t originDist2(int32_t x, int32_t z)
{
    return static_cast<int64_t>(x) * static_cast<int64_t>(x) +
           static_cast<int64_t>(z) * static_cast<int64_t>(z);
}

void trimGlobalTop(std::vector<NoSlimeHit> &hits)
{
    std::stable_sort(hits.begin(), hits.end(), [](const NoSlimeHit &a, const NoSlimeHit &b) {
        if (a.area != b.area) return a.area > b.area;
        const int64_t da = originDist2(a.x, a.z);
        const int64_t db = originDist2(b.x, b.z);
        if (da != db) return da < db;
        if (a.seed != b.seed) return a.seed < b.seed;
        if (a.x != b.x) return a.x < b.x;
        return a.z < b.z;
    });
    if (hits.size() > static_cast<size_t>(kGlobalTop)) hits.resize(static_cast<size_t>(kGlobalTop));
}

void publishProgress(const std::vector<NoSlimeHit> &hits)
{
    int64_t progress[8] = {};
    noslime_get_progress(progress);
    std::lock_guard<std::mutex> lock(gMu);
    gStatus.stage = static_cast<int>(progress[0]);
    // Never expose engine progress[1] as gStatus.done while still running —
    // stale done=1 on the first noslime_run makes the UI stop polling before
    // the job writes final hits (empty first search, OK on the second).
    gStatus.done = false;
    gStatus.paused = progress[2] != 0 || gPause.load();
    gStatus.current = progress[4];
    gStatus.total = progress[5];
    gStatus.elapsedMs = progress[6];
    gStatus.hits = hits;
    gStatus.running = true;
}

void job(NoSlimeRequest request)
{
    std::vector<NoSlimeHit> all;
    std::string error;

    try {
        for (size_t i = 0; i < request.seeds.size(); i++) {
            if (gStop.load()) break;
            {
                std::lock_guard<std::mutex> lock(gMu);
                gStatus.seedIndex = static_cast<int>(i);
            }

            while (gPause.load() && !gStop.load()) {
                noslime_pause();
                std::this_thread::sleep_for(std::chrono::milliseconds(100));
            }
            if (gStop.load()) {
                noslime_cancel();
                break;
            }
            noslime_resume();

            // Keep avoid id storage alive for the worker (pointer in NoSlimeParams).
            const std::vector<int32_t> avoidIds = request.avoidIds;
            NoSlimeParams params{};
            params.seed = request.seeds[i];
            params.afk_x0 = request.minX;
            params.afk_x1 = request.maxX;
            params.afk_z0 = request.minZ;
            params.afk_z1 = request.maxZ;
            params.threads = request.threads;
            params.biome_y = request.biomeY;
            params.max_results = request.maxResults;
            params.min_area = request.minArea;
            params.candidate_limit = request.candidateLimit;
            params.mc = request.mc;
            params.outer = request.outer;
            params.outer_square = request.outerSquare;
            params.exclude_inner = request.excludeInner;
            params.avoid_ids = avoidIds.empty() ? nullptr : avoidIds.data();
            params.avoid_count = static_cast<int32_t>(avoidIds.size());

            std::thread runner([params, avoidIds]() {
                NoSlimeParams local = params;
                local.avoid_ids = avoidIds.empty() ? nullptr : avoidIds.data();
                local.avoid_count = static_cast<int32_t>(avoidIds.size());
                noslime_run(&local);
            });

            // Wait until noslime_run flips done→0 so we never treat the previous
            // run's done=1 as completion, and never publish leftover g_results.
            bool started = false;
            for (;;) {
                int64_t progress[8] = {};
                noslime_get_progress(progress);
                const bool done = progress[1] != 0;
                const bool enginePaused = progress[2] != 0;

                if (gStop.load()) noslime_cancel();
                if (gPause.load() && !enginePaused) noslime_pause();
                if (!gPause.load() && enginePaused) noslime_resume();

                if (!started) {
                    if (done && !gStop.load()) {
                        std::this_thread::sleep_for(std::chrono::milliseconds(20));
                        continue;
                    }
                    started = true;
                    // Publish empty progress immediately so the UI drops stale hits.
                    publishProgress(all);
                    if (done) break;
                }

                std::vector<NoSlimeHit> live = all;
                // Only read engine results while this run is active — done=1 still
                // holds the previous search's buffer until noslime_run clears it.
                if (!done) {
                    const int32_t count = noslime_result_count();
                    if (count > 0) {
                        std::vector<NoSlimeResult> raw(static_cast<size_t>(count));
                        noslime_get_results(raw.data(), count);
                        for (const NoSlimeResult &hit : raw) {
                            NoSlimeHit item;
                            item.seed = request.seeds[i];
                            item.x = hit.x;
                            item.z = hit.z;
                            item.area = hit.area;
                            item.slime = hit.slime;
                            item.chunks = hit.chunks;
                            item.avoidX = hit.avoid_x;
                            item.avoidY = hit.avoid_y;
                            live.push_back(item);
                        }
                    }
                }
                trimGlobalTop(live);
                publishProgress(live);

                if (done) break;
                std::this_thread::sleep_for(std::chrono::milliseconds(100));
            }

            if (runner.joinable()) runner.join();

            if (gStop.load()) break;

            const char *err = noslime_last_error();
            if (err && err[0] != '\0') {
                error = err;
                break;
            }

            const int32_t count = noslime_result_count();
            std::vector<NoSlimeResult> raw(static_cast<size_t>(std::max(count, 0)));
            if (count > 0) noslime_get_results(raw.data(), count);
            for (const NoSlimeResult &hit : raw) {
                NoSlimeHit item;
                item.seed = request.seeds[i];
                item.x = hit.x;
                item.z = hit.z;
                item.area = hit.area;
                item.slime = hit.slime;
                item.chunks = hit.chunks;
                item.avoidX = hit.avoid_x;
                item.avoidY = hit.avoid_y;
                all.push_back(item);
            }
            trimGlobalTop(all);
        }
    } catch (const std::bad_alloc &) {
        error = "out-of-memory";
    } catch (const std::exception &ex) {
        error = ex.what();
    }

    if (gStop.load()) all.clear();
    else trimGlobalTop(all);
    {
        std::lock_guard<std::mutex> lock(gMu);
        gStatus.hits = all;
        gStatus.running = false;
        gStatus.done = true;
        gStatus.paused = false;
        gStatus.error = error;
        gStatus.stage = !error.empty()
            ? NOSLIME_STAGE_ERROR
            : (gStop.load() ? NOSLIME_STAGE_CANCELLED : NOSLIME_STAGE_DONE);
    }
    searchGateRelease(SearchOwner::NoSlime);
}

} // namespace

std::string noslimeStart(const NoSlimeRequest &request)
{
    if (request.seeds.empty()) return "no-seeds";
    if (request.maxX < request.minX || request.maxZ < request.minZ) return "bad-bounds";
    const int64_t width = static_cast<int64_t>(request.maxX) - request.minX + 1;
    const int64_t height = static_cast<int64_t>(request.maxZ) - request.minZ + 1;
    if (width <= 0 || height <= 0) return "bad-bounds";
    if (width > kMaxSpan || height > kMaxSpan) return "area-too-large";
    if (request.minX < kWorldMin || request.maxX > kWorldMax ||
        request.minZ < kWorldMin || request.maxZ > kWorldMax) {
        return "area-too-large";
    }
    if (request.threads < 1 || request.threads > kMaxThreads) return "bad-bounds";
    if (request.minArea < 0 || request.minArea > NOSLIME_RING_TOTAL) return "bad-bounds";
    if (request.maxResults < 1 || request.maxResults > kMaxResults) return "bad-bounds";
    if (request.biomeY < -64 || request.biomeY > 319) return "bad-bounds";

    {
        std::lock_guard<std::mutex> lock(gMu);
        if (gStatus.running) return "busy";
    }
    if (gThread.joinable()) gThread.join();
    if (!searchGateAcquire(SearchOwner::NoSlime)) return "busy";

    gPause.store(false);
    gStop.store(false);
    {
        std::lock_guard<std::mutex> lock(gMu);
        gStatus = {};
        gStatus.running = true;
        gStatus.seedCount = static_cast<int>(request.seeds.size());
    }
    try {
        gThread = std::thread(job, request);
    } catch (const std::exception &) {
        {
            std::lock_guard<std::mutex> lock(gMu);
            gStatus = {};
        }
        searchGateRelease(SearchOwner::NoSlime);
        return "search-start-failed";
    }
    return "";
}

void noslimePause()
{
    gPause.store(true);
    noslime_pause();
}

void noslimeResume()
{
    gPause.store(false);
    noslime_resume();
}

void noslimeStop()
{
    gStop.store(true);
    noslime_cancel();
}

NoSlimeStatus noslimePoll()
{
    bool running = false;
    {
        std::lock_guard<std::mutex> lock(gMu);
        running = gStatus.running;
    }
    if (!running && gThread.joinable()) gThread.join();
    std::lock_guard<std::mutex> lock(gMu);
    return gStatus;
}

std::vector<NoSlimeBiomeInfo> noslimeListBiomes(int mc)
{
    const int32_t total = noslime_list_biomes(mc, nullptr, 0);
    std::vector<NoSlimeBiome> raw(static_cast<size_t>(std::max(total, 0)));
    if (total > 0) noslime_list_biomes(mc, raw.data(), total);
    std::vector<NoSlimeBiomeInfo> out;
    out.reserve(raw.size());
    for (const NoSlimeBiome &item : raw) {
        NoSlimeBiomeInfo info;
        info.id = item.id;
        info.name = item.name;
        out.push_back(std::move(info));
    }
    return out;
}
