#include "double_monument_host.h"
#include "dungeon_host.h"
#include "flower_host.h"
#include "fortress_host.h"
#include "geode_host.h"
#include "lowy_host.h"
#include "map_service.h"
#include "multi_monument_host.h"
#include "noslime_host.h"
#include "river_host.h"
#include "slime_host.h"
#include "stronghold_detail.h"
#include "terrain_map.h"
#include "trial_detail.h"
#include "trial_host.h"
#include "witch_host.h"

#include "cubiomes/finders.h"
#include "cubiomes/generator.h"
#include "cubiomes/util.h"

#include <napi.h>

#include <cstring>
#include <iterator>
#include <map>
#include <utility>
#include <vector>

uint32_t mapFlags(bool largeBiomes)
{
    uint32_t flags = FORCE_OCEAN_VARIANTS;
    if (largeBiomes) flags |= LARGE_BIOMES;
    return flags;
}

bool readBool(const Napi::Object &args, const char *key)
{
    Napi::Value value = args.Get(key);
    if (value.IsUndefined() || value.IsNull()) return false;
    return value.ToBoolean().Value();
}

int64_t readSeed(const Napi::Value &value, bool allowText)
{
    if (value.IsNumber()) {
        return static_cast<int64_t>(value.As<Napi::Number>().Int64Value());
    }
    if (!value.IsString()) throw Napi::TypeError::New(value.Env(), "bad-seed");
    uint64_t seed = 0;
    if (!parseSeedText(value.As<Napi::String>().Utf8Value(), &seed, allowText))
        throw Napi::Error::New(value.Env(), "bad-seed");
    return static_cast<int64_t>(seed);
}

Napi::Value Versions(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    auto list = listMcVersions();
    Napi::Array out = Napi::Array::New(env, list.size());
    for (size_t i = 0; i < list.size(); i++) {
        Napi::Object item = Napi::Object::New(env);
        item.Set("id", list[i].id);
        item.Set("name", list[i].name);
        out.Set(i, item);
    }
    return out;
}

Napi::Value Features(const Napi::CallbackInfo &info)
{
    auto list = listFeatures();
    Napi::Env env = info.Env();
    Napi::Array out = Napi::Array::New(env, list.size());
    for (size_t i = 0; i < list.size(); i++) {
        Napi::Object item = Napi::Object::New(env);
        item.Set("id", list[i].id);
        item.Set("key", list[i].key);
        item.Set("dim", list[i].dim);
        out.Set(i, item);
    }
    return out;
}

// 前置声明：BoxToObject 定义在本文件靠后的位置，一期新增的 wrapper 需要它。
Napi::Object BoxToObject(Napi::Env env, const Box3i &box);

/** 一期：各图层在当前版本下是否可用（勾选框禁用与 tooltip 用）。 */
Napi::Value OverlayCapabilityOp(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    int mc = args.Get("mc").As<Napi::Number>().Int32Value();
    const OverlayCapability cap = overlayCapability(mc);
    Napi::Env env = info.Env();
    Napi::Object out = Napi::Object::New(env);
    out.Set("cityTier", cap.cityTier);
    out.Set("citySilence", cap.citySilence);
    out.Set("cityWard", cap.cityWard);
    out.Set("citySwiftSneak", cap.citySwiftSneak);
    out.Set("cityGoldenApple", cap.cityGoldenApple);
    out.Set("supported", overlaySupported(mc));
    return out;
}


/** 下界要塞 / 末地城的箱子战利品。 */
Napi::Value MonumentSpongeOp(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    int mc = args.Get("mc").As<Napi::Number>().Int32Value();
    int64_t seed = readSeed(args.Get("seed"), true);
    int flags = args.Has("flags") ? args.Get("flags").As<Napi::Number>().Int32Value() : 0;
    std::vector<std::pair<int, int>> monuments;
    if (args.Has("monuments") && args.Get("monuments").IsArray()) {
        Napi::Array arr = args.Get("monuments").As<Napi::Array>();
        for (uint32_t i = 0; i < arr.Length(); i++) {
            Napi::Object m = arr.Get(i).As<Napi::Object>();
            monuments.emplace_back(m.Get("x").As<Napi::Number>().Int32Value(),
                                   m.Get("z").As<Napi::Number>().Int32Value());
        }
    }
    auto list = loots::monumentSponge(mc, static_cast<uint64_t>(seed),
                                      static_cast<uint32_t>(flags), monuments);
    Napi::Env env = info.Env();
    Napi::Array out = Napi::Array::New(env, list.size());
    for (size_t i = 0; i < list.size(); i++) {
        Napi::Object obj = Napi::Object::New(env);
        obj.Set("x", list[i].x);
        obj.Set("z", list[i].z);
        obj.Set("rooms", list[i].rooms);
        obj.Set("spongeRooms", list[i].spongeRooms);
        Napi::Array rooms = Napi::Array::New(env, list[i].sponges.size());
        for (size_t j = 0; j < list[i].sponges.size(); j++) {
            Napi::Object r = Napi::Object::New(env);
            r.Set("x", list[i].sponges[j].minX);
            r.Set("y", list[i].sponges[j].minY);
            r.Set("z", list[i].sponges[j].minZ);
            rooms.Set(j, r);
        }
        obj.Set("rooms3d", rooms);
        out.Set(i, obj);
    }
    return out;
}

Napi::Value LootChestsOp(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    int mc = args.Get("mc").As<Napi::Number>().Int32Value();
    int64_t seed = readSeed(args.Get("seed"), true);
    // Each entry may carry its own structure type. Grouping by type avoids the
    // old cross-product (evaluating a fortress position as a mansion, which
    // yields bogus chests because every generator accepts an arbitrary point).
    std::map<int, std::vector<std::pair<int, int>>> byType;
    std::vector<std::pair<int, int>> untyped;
    if (args.Has("structures") && args.Get("structures").IsArray()) {
        Napi::Array arr = args.Get("structures").As<Napi::Array>();
        for (uint32_t i = 0; i < arr.Length(); i++) {
            Napi::Object s = arr.Get(i).As<Napi::Object>();
            const std::pair<int, int> pos{s.Get("x").As<Napi::Number>().Int32Value(),
                                         s.Get("z").As<Napi::Number>().Int32Value()};
            if (s.Has("type")) {
                byType[s.Get("type").As<Napi::Number>().Int32Value()].push_back(pos);
            } else {
                untyped.push_back(pos);
            }
        }
    }
    std::vector<int> types;
    if (args.Has("types") && args.Get("types").IsArray()) {
        Napi::Array arr = args.Get("types").As<Napi::Array>();
        for (uint32_t i = 0; i < arr.Length(); i++)
            types.push_back(arr.Get(i).As<Napi::Number>().Int32Value());
    }
    std::vector<LootChestInfo> list;
    for (const auto &[type, positions] : byType) {
        auto part = lootChests(mc, static_cast<uint64_t>(seed), positions, {type});
        list.insert(list.end(), std::make_move_iterator(part.begin()),
                    std::make_move_iterator(part.end()));
    }
    if (!untyped.empty()) {
        auto part = lootChests(mc, static_cast<uint64_t>(seed), untyped, types);
        list.insert(list.end(), std::make_move_iterator(part.begin()),
                    std::make_move_iterator(part.end()));
    }
    Napi::Env env = info.Env();
    Napi::Array out = Napi::Array::New(env, list.size());
    for (size_t i = 0; i < list.size(); i++) {
        Napi::Object obj = Napi::Object::New(env);
        obj.Set("type", list[i].type);
        obj.Set("x", list[i].x);
        obj.Set("z", list[i].z);
        obj.Set("exists", list[i].exists);
        obj.Set("pieces", list[i].pieces);
        obj.Set("hasLoot", list[i].hasLoot);
        obj.Set("hasAllay", list[i].hasAllay);
        obj.Set("allayCages", list[i].allayCages);
        obj.Set("lootKind", list[i].lootKind);
        obj.Set("hasTrim", list[i].hasTrim);
        obj.Set("hasNetherite", list[i].hasNetherite);
        obj.Set("hasSnifferEgg", list[i].hasSnifferEgg);
        obj.Set("hasGoldenApple", list[i].hasGoldenApple);
        obj.Set("hasPiglinBanner", list[i].hasPiglinBanner);
        obj.Set("trimKinds", list[i].trimKinds);
        obj.Set("discKinds", list[i].discKinds);
        obj.Set("miscKinds", list[i].miscKinds);
        obj.Set("sherdKinds", list[i].sherdKinds);
        obj.Set("discFragments", list[i].discFragments);
        obj.Set("categoryMask", list[i].categoryMask);
        obj.Set("approximate", list[i].approximate);
        obj.Set("reliable", list[i].reliable);
        Napi::Array chests = Napi::Array::New(env, list[i].chests.size());
        for (size_t c = 0; c < list[i].chests.size(); c++) {
            Napi::Object co = Napi::Object::New(env);
            co.Set("x", list[i].chests[c].x);
            co.Set("y", list[i].chests[c].y);
            co.Set("z", list[i].chests[c].z);
            co.Set("trim", list[i].chests[c].trim);
            co.Set("silence", list[i].chests[c].silence);
            co.Set("ward", list[i].chests[c].ward);
            co.Set("netheriteUpgrade", list[i].chests[c].netheriteUpgrade);
            co.Set("goldenApples", list[i].chests[c].goldenApples);
            co.Set("snifferEgg", list[i].chests[c].snifferEgg);
            co.Set("piglinBanner", list[i].chests[c].piglinBanner);
            co.Set("trimKinds", list[i].chests[c].trimKinds);
            co.Set("discKinds", list[i].chests[c].discKinds);
            co.Set("miscKinds", list[i].chests[c].miscKinds);
            co.Set("sherdKinds", list[i].chests[c].sherdKinds);
            co.Set("discFragments", list[i].chests[c].discFragments);
            co.Set("container", list[i].chests[c].container);
            co.Set("approximate", list[i].chests[c].approximate);
            Napi::Array levels =
                Napi::Array::New(env, list[i].chests[c].swiftSneakLevels.size());
            for (size_t k = 0; k < list[i].chests[c].swiftSneakLevels.size(); k++)
                levels.Set(k, list[i].chests[c].swiftSneakLevels[k]);
            co.Set("swiftSneakLevels", levels);
            chests.Set(c, co);
        }
        obj.Set("chests", chests);
        out.Set(i, obj);
    }
    return out;
}

/** 古城箱子详情（host 注入 geode 布局后求值）。 */
Napi::Value AncientCityChests(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    int mc = args.Get("mc").As<Napi::Number>().Int32Value();
    bool large = readBool(args, "largeBiomes");
    int64_t seed = readSeed(args.Get("seed"), true);
    std::vector<std::pair<int, int>> cities;
    if (args.Has("cities") && args.Get("cities").IsArray()) {
        Napi::Array arr = args.Get("cities").As<Napi::Array>();
        cities.reserve(arr.Length());
        for (uint32_t i = 0; i < arr.Length(); i++) {
            Napi::Object city = arr.Get(i).As<Napi::Object>();
            cities.emplace_back(city.Get("x").As<Napi::Number>().Int32Value(),
                                city.Get("z").As<Napi::Number>().Int32Value());
        }
    }
    auto list = ancientCityChests(mc, static_cast<uint64_t>(seed), mapFlags(large), cities);
    Napi::Env outEnv = info.Env();
    Napi::Array out = Napi::Array::New(outEnv, list.size());
    for (size_t i = 0; i < list.size(); i++) {
        const CityChestInfo &item = list[i];
        Napi::Object obj = Napi::Object::New(outEnv);
        obj.Set("x", item.x);
        obj.Set("z", item.z);
        obj.Set("chunkX", item.chunkX);
        obj.Set("chunkZ", item.chunkZ);
        obj.Set("exists", item.exists);
        obj.Set("pieces", item.pieces);
        obj.Set("bounds", BoxToObject(outEnv, item.bounds));
        Napi::Array chests = Napi::Array::New(outEnv, item.chests.size());
        for (size_t c = 0; c < item.chests.size(); c++) {
            const CityChest &chest = item.chests[c];
            Napi::Object cobj = Napi::Object::New(outEnv);
            cobj.Set("x", chest.x);
            cobj.Set("y", chest.y);
            cobj.Set("z", chest.z);
            cobj.Set("kind", chest.kind);
            cobj.Set("silence", chest.silence != 0);
            cobj.Set("ward", chest.ward != 0);
            cobj.Set("goldenApples", chest.enchantedGoldenApples);
            cobj.Set("discKinds", chest.discKinds);
            cobj.Set("miscKinds", chest.miscKinds);
            cobj.Set("discFragments", chest.discFragments);
            cobj.Set("lootSeed", Napi::BigInt::New(outEnv, chest.lootSeed));
            Napi::Array levels = Napi::Array::New(outEnv, chest.swiftSneakLevels.size());
            for (size_t k = 0; k < chest.swiftSneakLevels.size(); k++)
                levels.Set(k, chest.swiftSneakLevels[k]);
            cobj.Set("swiftSneakLevels", levels);
            chests.Set(c, cobj);
        }
        obj.Set("chests", chests);
        out.Set(i, obj);
    }
    return out;
}

Napi::Value RenderTiles(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    int mc = args.Get("mc").As<Napi::Number>().Int32Value();
    int dim = args.Get("dim").As<Napi::Number>().Int32Value();
    int y = args.Get("y").As<Napi::Number>().Int32Value();
    int sx = args.Get("sx").As<Napi::Number>().Int32Value();
    int sz = args.Get("sz").As<Napi::Number>().Int32Value();
    bool large = readBool(args, "largeBiomes");
    int64_t seed = readSeed(args.Get("seed"), true);
    // Optional layer: absent/0 keeps the historical biome path byte for byte.
    int layer = MAP_LAYER_BIOME;
    Napi::Value layerArg = args.Get("layer");
    if (!layerArg.IsUndefined() && !layerArg.IsNull()) {
        if (!layerArg.IsNumber()) throw Napi::Error::New(info.Env(), "bad-layer");
        layer = layerArg.As<Napi::Number>().Int32Value();
    }
    if (layer < MAP_LAYER_BIOME || layer > MAP_LAYER_TERRAIN_CAVES)
        throw Napi::Error::New(info.Env(), "bad-layer");
    if (layer != MAP_LAYER_BIOME && (sx < 4 || sz < 4 || sx > 1024 || sz > 1024))
        throw Napi::Error::New(info.Env(), "bad-size");
    Napi::Array requested = args.Get("tiles").As<Napi::Array>();
    if (requested.Length() > 512) throw Napi::Error::New(info.Env(), "too-many-tiles");
    std::vector<TileSpec> tiles;
    tiles.reserve(requested.Length());
    for (uint32_t i = 0; i < requested.Length(); i++) {
        Napi::Object item = requested.Get(i).As<Napi::Object>();
        TileSpec tile;
        tile.scale = item.Get("scale").As<Napi::Number>().Int32Value();
        tile.x = item.Get("x").As<Napi::Number>().Int32Value();
        tile.z = item.Get("z").As<Napi::Number>().Int32Value();
        tile.sx = sx;
        tile.sz = sz;
        tiles.push_back(tile);
    }
    int workers = 0;
    Napi::Value workersArg = args.Get("workers");
    if (!workersArg.IsUndefined() && !workersArg.IsNull()) {
        if (!workersArg.IsNumber()) throw Napi::Error::New(info.Env(), "bad-workers");
        workers = workersArg.As<Napi::Number>().Int32Value();
    }
    bool showLiquidSurface = false;
    Napi::Value liquidArg = args.Get("showLiquidSurface");
    if (!liquidArg.IsUndefined() && !liquidArg.IsNull()) {
        if (!liquidArg.IsBoolean()) throw Napi::Error::New(info.Env(), "bad-showLiquidSurface");
        showLiquidSurface = liquidArg.As<Napi::Boolean>().Value();
    }
    bool surfaceBiomes = false;
    Napi::Value surfaceArg = args.Get("surfaceBiomes");
    if (!surfaceArg.IsUndefined() && !surfaceArg.IsNull()) {
        if (!surfaceArg.IsBoolean()) throw Napi::Error::New(info.Env(), "bad-surfaceBiomes");
        surfaceBiomes = surfaceArg.As<Napi::Boolean>().Value();
    }
    std::vector<TileImage> images;
    if (layer == MAP_LAYER_BIOME) {
        renderTiles(mc, static_cast<uint64_t>(seed), dim, mapFlags(large), y, tiles, images, workers);
    } else {
        renderTerrainTiles(mc, static_cast<uint64_t>(seed), dim, mapFlags(large), y, layer,
                           showLiquidSurface, surfaceBiomes, tiles, images);
    }
    const size_t rgbaStride = static_cast<size_t>(sx) * static_cast<size_t>(sz) * 4;
    // Only 1:1 tiles carry the extra height/liquid/cave payload; both sides
    // derive the layout from (layer, scale) so the lengths always agree.
    const int firstScale = tiles.empty() ? 0 : tiles[0].scale;
    const size_t cells = static_cast<size_t>(sx / 4) * static_cast<size_t>(sz / 4);
    const size_t heightStride = layer > 0 && firstScale == 1
        ? static_cast<size_t>(sx) * static_cast<size_t>(sz) * 2 : 0;
    const size_t liquidStride = heightStride;
    const size_t liquidKindStride = heightStride ? static_cast<size_t>(sx) * static_cast<size_t>(sz) : 0;
    const size_t maskStride = layer == MAP_LAYER_TERRAIN_CAVES && firstScale == 1 ? cells : 0;
    const size_t floodStride = maskStride ? cells * 2 : 0;
    const size_t perTile =
        rgbaStride + heightStride + liquidStride + liquidKindStride + maskStride + floodStride;
    std::vector<uint8_t> packed(images.size() * perTile, 0);
    for (size_t i = 0; i < images.size(); i++) {
        uint8_t *base = packed.data() + i * perTile;
        if (images[i].rgba.size() == rgbaStride)
            std::memcpy(base, images[i].rgba.data(), rgbaStride);
        if (heightStride && images[i].height.size() == static_cast<size_t>(sx) * sz)
            std::memcpy(base + rgbaStride, images[i].height.data(), heightStride);
        if (liquidStride && images[i].liquidY.size() == static_cast<size_t>(sx) * sz)
            std::memcpy(base + rgbaStride + heightStride, images[i].liquidY.data(), liquidStride);
        if (liquidKindStride && images[i].liquidKind.size() == static_cast<size_t>(sx) * sz)
            std::memcpy(base + rgbaStride + heightStride + liquidStride, images[i].liquidKind.data(),
                        liquidKindStride);
        const size_t afterLiquid = rgbaStride + heightStride + liquidStride + liquidKindStride;
        if (maskStride && images[i].cave.size() == cells)
            std::memcpy(base + afterLiquid, images[i].cave.data(), maskStride);
        if (floodStride && images[i].floodY.size() == cells)
            std::memcpy(base + afterLiquid + maskStride, images[i].floodY.data(), floodStride);
    }
    return Napi::Buffer<uint8_t>::Copy(info.Env(), packed.data(), packed.size());
}

Napi::Value SlimeMask(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    int cx = args.Get("cx").As<Napi::Number>().Int32Value();
    int cz = args.Get("cz").As<Napi::Number>().Int32Value();
    int width = args.Get("w").As<Napi::Number>().Int32Value();
    int height = args.Get("h").As<Napi::Number>().Int32Value();
    if (width < 1 || height < 1 || width > 2048 || height > 2048)
        throw Napi::Error::New(info.Env(), "bad-size");
    int64_t seed = readSeed(args.Get("seed"), true);
    std::vector<uint8_t> mask;
    slimeMask(static_cast<uint64_t>(seed), cx, cz, width, height, mask);
    return Napi::Buffer<uint8_t>::Copy(info.Env(), mask.data(), mask.size());
}

Napi::Value RenderTile(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    int mc = args.Get("mc").As<Napi::Number>().Int32Value();
    int dim = args.Get("dim").As<Napi::Number>().Int32Value();
    int scale = args.Get("scale").As<Napi::Number>().Int32Value();
    int x = args.Get("x").As<Napi::Number>().Int32Value();
    int z = args.Get("z").As<Napi::Number>().Int32Value();
    int sx = args.Get("sx").As<Napi::Number>().Int32Value();
    int sz = args.Get("sz").As<Napi::Number>().Int32Value();
    int y = args.Get("y").As<Napi::Number>().Int32Value();
    bool large = readBool(args, "largeBiomes");
    int64_t seed = readSeed(args.Get("seed"), true);
    std::vector<uint8_t> rgba;
    std::string error;
    if (!renderBiomeTile(mc, static_cast<uint64_t>(seed), dim, mapFlags(large), scale, x, z, sx, sz, y, rgba, error))
        throw Napi::Error::New(info.Env(), error);
    return Napi::Buffer<uint8_t>::Copy(info.Env(), rgba.data(), rgba.size());
}

Napi::Value BiomeAt(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    int mc = args.Get("mc").As<Napi::Number>().Int32Value();
    int dim = args.Get("dim").As<Napi::Number>().Int32Value();
    int x = args.Get("x").As<Napi::Number>().Int32Value();
    int y = args.Get("y").As<Napi::Number>().Int32Value();
    int z = args.Get("z").As<Napi::Number>().Int32Value();
    bool large = readBool(args, "largeBiomes");
    int64_t seed = readSeed(args.Get("seed"), true);
    bool surfaceBiomes = false;
    Napi::Value surfaceArg = args.Get("surfaceBiomes");
    if (!surfaceArg.IsUndefined() && !surfaceArg.IsNull()) {
        if (!surfaceArg.IsBoolean()) throw Napi::Error::New(info.Env(), "bad-surfaceBiomes");
        surfaceBiomes = surfaceArg.As<Napi::Boolean>().Value();
    }
    int queryY = y;
    if (surfaceBiomes && dim == DIM_OVERWORLD && mc >= MC_1_18) {
        queryY = overworldDisplaySolidTop(mc, static_cast<uint64_t>(seed), mapFlags(large), x, z, y);
    }
    int id = biomeAt(mc, static_cast<uint64_t>(seed), dim, mapFlags(large), x, queryY, z);
    const char *name = biome2str(mc, id);
    Napi::Object out = Napi::Object::New(info.Env());
    out.Set("id", id);
    out.Set("name", name ? name : "");
    return out;
}

Napi::Object BiomeColorToObject(Napi::Env env, const BiomeColorEntry &entry)
{
    Napi::Object out = Napi::Object::New(env);
    out.Set("id", entry.id);
    out.Set("name", entry.name);
    out.Set("r", entry.r);
    out.Set("g", entry.g);
    out.Set("b", entry.b);
    return out;
}

Napi::Value ListBiomeColors(const Napi::CallbackInfo &info)
{
    int dim = DIM_UNDEF;
    if (info.Length() > 0 && info[0].IsObject()) {
        Napi::Object args = info[0].As<Napi::Object>();
        if (args.Has("dim") && args.Get("dim").IsNumber())
            dim = args.Get("dim").As<Napi::Number>().Int32Value();
    }
    auto list = listBiomeColors(dim);
    Napi::Env env = info.Env();
    Napi::Array out = Napi::Array::New(env, list.size());
    for (size_t i = 0; i < list.size(); i++) out.Set(i, BiomeColorToObject(env, list[i]));
    return out;
}

BiomeColorEntry readBiomeColorEntry(const Napi::Object &item)
{
    BiomeColorEntry entry;
    entry.id = item.Get("id").As<Napi::Number>().Int32Value();
    if (item.Has("name") && item.Get("name").IsString())
        entry.name = item.Get("name").As<Napi::String>().Utf8Value();
    entry.r = item.Get("r").As<Napi::Number>().Int32Value();
    entry.g = item.Get("g").As<Napi::Number>().Int32Value();
    entry.b = item.Get("b").As<Napi::Number>().Int32Value();
    return entry;
}

Napi::Value SetBiomeColor(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    BiomeColorEntry entry = readBiomeColorEntry(args);
    setBiomeColor(entry.id, entry.r, entry.g, entry.b);
    return info.Env().Undefined();
}

Napi::Value SetBiomeColors(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    Napi::Value colorsValue = args.Get("colors");
    if (!colorsValue.IsArray()) throw Napi::TypeError::New(info.Env(), "bad-colors");
    Napi::Array colors = colorsValue.As<Napi::Array>();
    std::vector<BiomeColorEntry> entries;
    entries.reserve(colors.Length());
    for (uint32_t i = 0; i < colors.Length(); i++) {
        Napi::Value item = colors.Get(i);
        if (!item.IsObject()) continue;
        entries.push_back(readBiomeColorEntry(item.As<Napi::Object>()));
    }
    setBiomeColors(entries);
    return info.Env().Undefined();
}

Napi::Value ResetBiomeColors(const Napi::CallbackInfo &info)
{
    resetBiomeColors();
    return info.Env().Undefined();
}

Napi::Value DimBiomeColors(const Napi::CallbackInfo &info)
{
    dimBiomeColors();
    return info.Env().Undefined();
}

Napi::Value ApplyBiomeColorText(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    if (!args.Get("text").IsString()) throw Napi::TypeError::New(info.Env(), "bad-text");
    const std::string text = args.Get("text").As<Napi::String>().Utf8Value();
    const int mapped = applyBiomeColorText(text.c_str());
    Napi::Object out = Napi::Object::New(info.Env());
    out.Set("mapped", mapped);
    return out;
}

Napi::Value SetBiomeHighlight(const Napi::CallbackInfo &info)
{
    std::vector<int> ids;
    if (info.Length() > 0 && info[0].IsObject()) {
        Napi::Object args = info[0].As<Napi::Object>();
        Napi::Value value = args.Get("ids");
        if (value.IsArray()) {
            Napi::Array arr = value.As<Napi::Array>();
            ids.reserve(arr.Length());
            for (uint32_t i = 0; i < arr.Length(); i++) {
                Napi::Value item = arr.Get(i);
                if (item.IsNumber()) ids.push_back(item.As<Napi::Number>().Int32Value());
            }
        }
    }
    setBiomeHighlight(ids);
    return info.Env().Undefined();
}

Napi::Object BoxToObject(Napi::Env env, const Box3i &box)
{
    Napi::Object out = Napi::Object::New(env);
    out.Set("minX", box.minX);
    out.Set("minY", box.minY);
    out.Set("minZ", box.minZ);
    out.Set("maxX", box.maxX);
    out.Set("maxY", box.maxY);
    out.Set("maxZ", box.maxZ);
    return out;
}

Napi::Array BoxesToArray(Napi::Env env, const std::vector<Box3i> &boxes)
{
    Napi::Array out = Napi::Array::New(env, boxes.size());
    for (size_t i = 0; i < boxes.size(); i++) out.Set(i, BoxToObject(env, boxes[i]));
    return out;
}

Napi::Value Structures(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    int mc = args.Get("mc").As<Napi::Number>().Int32Value();
    int dim = args.Get("dim").As<Napi::Number>().Int32Value();
    int x0 = args.Get("x0").As<Napi::Number>().Int32Value();
    int z0 = args.Get("z0").As<Napi::Number>().Int32Value();
    int x1 = args.Get("x1").As<Napi::Number>().Int32Value();
    int z1 = args.Get("z1").As<Napi::Number>().Int32Value();
    bool large = readBool(args, "largeBiomes");
    int64_t seed = readSeed(args.Get("seed"), true);
    std::vector<int> types;
    Napi::Array requested = args.Get("types").As<Napi::Array>();
    for (uint32_t i = 0; i < requested.Length(); i++)
        types.push_back(requested.Get(i).As<Napi::Number>().Int32Value());
    auto found = featuresInView(mc, static_cast<uint64_t>(seed), dim, mapFlags(large), x0, z0, x1, z1, types);
    Napi::Array out = Napi::Array::New(info.Env(), found.size());
    for (size_t i = 0; i < found.size(); i++) {
        Napi::Object item = Napi::Object::New(info.Env());
        item.Set("type", found[i].type);
        item.Set("x", found[i].x);
        item.Set("z", found[i].z);
        item.Set("variant", found[i].variant);
        if (found[i].hasY) item.Set("y", found[i].y);
        if (found[i].heightRejected) item.Set("heightRejected", true);
        if (found[i].hasFrame) {
            item.Set("large", BoxToObject(info.Env(), found[i].large));
            item.Set("pieces", BoxesToArray(info.Env(), found[i].pieces));
        }
        out.Set(i, item);
    }
    return out;
}

Napi::Value StructureBounds(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    int mc = args.Get("mc").As<Napi::Number>().Int32Value();
    int type = args.Get("type").As<Napi::Number>().Int32Value();
    int x = args.Get("x").As<Napi::Number>().Int32Value();
    int z = args.Get("z").As<Napi::Number>().Int32Value();
    int64_t seed = readSeed(args.Get("seed"), true);
    if (type != Fortress) return info.Env().Null();

    FortressBounds bounds;
    if (!fortressBounds(mc, static_cast<uint64_t>(seed), x, z, bounds)) return info.Env().Null();

    Napi::Object out = Napi::Object::New(info.Env());
    out.Set("large", BoxToObject(info.Env(), bounds.large));
    out.Set("start", BoxToObject(info.Env(), bounds.start));
    out.Set("small", BoxToObject(info.Env(), bounds.start));
    out.Set("pieces", BoxesToArray(info.Env(), bounds.pieces));
    return out;
}

Napi::Value SwampHutHeight(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    int mc = args.Get("mc").As<Napi::Number>().Int32Value();
    int x = args.Get("x").As<Napi::Number>().Int32Value();
    int z = args.Get("z").As<Napi::Number>().Int32Value();
    bool large = readBool(args, "largeBiomes");
    int64_t seed = readSeed(args.Get("seed"), true);

    SwampHutHeightInfo result;
    if (!swampHutHeight(mc, static_cast<uint64_t>(seed), large, x, z, result)) {
        return info.Env().Null();
    }
    Napi::Object out = Napi::Object::New(info.Env());
    out.Set("x", result.x);
    out.Set("z", result.z);
    out.Set("y", result.y);
    out.Set("canGenerate", result.canGenerate);
    return out;
}

Napi::Value Weirdness(const Napi::CallbackInfo &info)
{
    int64_t seed = readSeed(info[0], false);
    return Napi::Number::New(info.Env(), lowyWeirdness(seed));
}

Napi::Value Supports(const Napi::CallbackInfo &info)
{
    return Napi::Boolean::New(info.Env(), lowySupports(info[0].As<Napi::Number>().Int32Value()));
}

std::vector<int64_t> readSeeds(Napi::Env env, const Napi::Value &value)
{
    std::vector<int64_t> seeds;
    if (value.IsArray()) {
        Napi::Array arr = value.As<Napi::Array>();
        for (uint32_t i = 0; i < arr.Length(); i++) {
            std::string line = arr.Get(i).As<Napi::String>().Utf8Value();
            uint64_t seed = 0;
            if (parseSeedText(line, &seed, false)) seeds.push_back(static_cast<int64_t>(seed));
        }
        return seeds;
    }
    if (!value.IsString()) throw Napi::TypeError::New(env, "bad-seed");
    std::string text = value.As<Napi::String>().Utf8Value();
    size_t start = 0;
    while (start <= text.size()) {
        size_t end = text.find_first_of("\r\n", start);
        std::string line = text.substr(start, end == std::string::npos ? std::string::npos : end - start);
        uint64_t seed = 0;
        if (parseSeedText(line, &seed, false)) seeds.push_back(static_cast<int64_t>(seed));
        if (end == std::string::npos) break;
        start = end + 1;
    }
    return seeds;
}

Napi::Value SearchStart(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    LowyRequest request;
    std::string page = args.Get("page").As<Napi::String>().Utf8Value();
    if (page == "lowy-single") request.mode = 0;
    else if (page == "lowy-list") request.mode = 0;
    else if (page == "lowy-fast") request.mode = 2;
    else throw Napi::Error::New(info.Env(), "unknown-page");
    request.mc = args.Get("mc").As<Napi::Number>().Int32Value();
    request.threads = args.Get("threads").As<Napi::Number>().Int32Value();
    request.minX = args.Get("minX").As<Napi::Number>().Int32Value();
    request.maxX = args.Get("maxX").As<Napi::Number>().Int32Value();
    request.minZ = args.Get("minZ").As<Napi::Number>().Int32Value();
    request.maxZ = args.Get("maxZ").As<Napi::Number>().Int32Value();
    request.fastMode = args.Has("fastMode") ? args.Get("fastMode").As<Napi::Boolean>().Value() : true;
    request.allowGpu = args.Has("allowGpu") ? args.Get("allowGpu").As<Napi::Boolean>().Value() : false;
    request.ratioPercent = args.Get("ratio").As<Napi::Number>().FloatValue();
    request.riverWeight = args.Has("riverWeight") ? args.Get("riverWeight").As<Napi::Number>().FloatValue() : 0.70f;
    /* B1: optional precise layer window.  Type-guarded so a malformed page
     * cannot crash the native host; an invalid window is rejected by
     * lowyStart() with the "bad-y-range" code. */
    auto intArg = [&args](const char *key, int fallback) {
        if (!args.Has(key)) return fallback;
        Napi::Value value = args.Get(key);
        return value.IsNumber() ? value.As<Napi::Number>().Int32Value() : fallback;
    };
    request.yMin = intArg("yMin", -63);
    request.yMax = intArg("yMax", -51);
    request.afkY = intArg("afkY", -39);
    if (page == "lowy-list") request.seeds = readSeeds(info.Env(), args.Get("seeds"));
    else request.seeds.push_back(readSeed(args.Get("seed"), false));
    std::string error = lowyStart(request);
    if (!error.empty()) throw Napi::Error::New(info.Env(), error);
    return info.Env().Undefined();
}

Napi::Object statusToObject(Napi::Env env, const LowyStatus &status)
{
    Napi::Object out = Napi::Object::New(env);
    out.Set("running", status.running);
    out.Set("done", status.done);
    out.Set("paused", status.paused);
    out.Set("phase", status.phase);
    out.Set("current", status.current);
    out.Set("total", status.total);
    out.Set("seedIndex", status.seedIndex);
    out.Set("seedCount", status.seedCount);
    out.Set("afkY", status.afkY);
    out.Set("fullArea", status.fullArea);
    out.Set("error", status.error);
    out.Set("scanBackend", status.scanBackend);
    out.Set("gpuReason", status.gpuReason);
    out.Set("gpuDevice", status.gpuDevice);
    /* 展示分母随采样窗口变化；默认窗口仍是 49659。 */
    const double area = status.fullArea > 0 ? status.fullArea : 49659.0;
    Napi::Array hits = Napi::Array::New(env, status.hits.size());
    for (size_t i = 0; i < status.hits.size(); i++) {
        const auto &hit = status.hits[i];
        Napi::Object item = Napi::Object::New(env);
        item.Set("seed", Napi::BigInt::New(env, hit.seed));
        item.Set("x", hit.x);
        item.Set("z", hit.z);
        item.Set("total", hit.total);
        item.Set("cave", hit.cave);
        item.Set("river", hit.river);
        item.Set("ratio", hit.total / area * 100.0);
        hits.Set(i, item);
    }
    out.Set("hits", hits);
    return out;
}

Napi::Value SearchPoll(const Napi::CallbackInfo &info)
{
    return statusToObject(info.Env(), lowyPoll());
}

Napi::Value SearchPause(const Napi::CallbackInfo &info)
{
    lowyPause();
    return info.Env().Undefined();
}

Napi::Value SearchResume(const Napi::CallbackInfo &info)
{
    lowyResume();
    return info.Env().Undefined();
}

Napi::Value SearchStop(const Napi::CallbackInfo &info)
{
    lowyStop();
    return info.Env().Undefined();
}

Napi::Value SlimeFarmStart(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    SlimeRequest request;
    request.mc = args.Get("mc").As<Napi::Number>().Int32Value();
    request.versionRule = args.Has("versionRule") ? args.Get("versionRule").As<Napi::Number>().Int32Value() : 3;
    request.threads = args.Get("threads").As<Napi::Number>().Int32Value();
    request.minSlimeArea = args.Get("minSlimeArea").As<Napi::Number>().Int64Value();
    request.minX = args.Get("minX").As<Napi::Number>().Int32Value();
    request.maxX = args.Get("maxX").As<Napi::Number>().Int32Value();
    request.minZ = args.Get("minZ").As<Napi::Number>().Int32Value();
    request.maxZ = args.Get("maxZ").As<Napi::Number>().Int32Value();
    request.convert = readBool(args, "convert");
    request.seeds = readSeeds(info.Env(), args.Get("seeds"));
    std::string error = slimeStart(request);
    if (!error.empty()) throw Napi::Error::New(info.Env(), error);
    return info.Env().Undefined();
}

Napi::Object slimeStatusToObject(Napi::Env env, const SlimeStatus &status)
{
    Napi::Object out = Napi::Object::New(env);
    out.Set("running", status.running);
    out.Set("done", status.done);
    out.Set("paused", status.paused);
    out.Set("stage", status.stage);
    out.Set("current", Napi::Number::New(env, static_cast<double>(status.current)));
    out.Set("total", Napi::Number::New(env, static_cast<double>(status.total)));
    out.Set("tilesDone", Napi::Number::New(env, static_cast<double>(status.tilesDone)));
    out.Set("tilesTotal", Napi::Number::New(env, static_cast<double>(status.tilesTotal)));
    out.Set("seedIndex", status.seedIndex);
    out.Set("seedCount", status.seedCount);
    out.Set("error", status.error);
    Napi::Array hits = Napi::Array::New(env, status.hits.size());
    for (size_t i = 0; i < status.hits.size(); i++) {
        const auto &hit = status.hits[i];
        Napi::Object item = Napi::Object::New(env);
        item.Set("seed", Napi::BigInt::New(env, hit.seed));
        item.Set("x", Napi::Number::New(env, static_cast<double>(hit.x)));
        item.Set("z", Napi::Number::New(env, static_cast<double>(hit.z)));
        item.Set("area", Napi::Number::New(env, static_cast<double>(hit.area)));
        item.Set("areaEquiv", hit.areaEquiv);
        item.Set("chunks", hit.chunks);
        hits.Set(i, item);
    }
    out.Set("hits", hits);
    return out;
}

Napi::Value SlimeFarmPoll(const Napi::CallbackInfo &info)
{
    return slimeStatusToObject(info.Env(), slimePoll());
}

Napi::Value SlimeFarmPause(const Napi::CallbackInfo &info)
{
    slimePause();
    return info.Env().Undefined();
}

Napi::Value SlimeFarmResume(const Napi::CallbackInfo &info)
{
    slimeResume();
    return info.Env().Undefined();
}

Napi::Value SlimeFarmStop(const Napi::CallbackInfo &info)
{
    slimeStop();
    return info.Env().Undefined();
}

Napi::Value WitchSearchStart(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    WitchRequest request;
    request.versionGroup = args.Get("versionGroup").As<Napi::Number>().Int32Value();
    request.largeBiomes = readBool(args, "largeBiomes");
    request.singleBiome = readBool(args, "singleBiome");
    request.threads = args.Get("threads").As<Napi::Number>().Int32Value();
    request.maxY = args.Get("maxY").As<Napi::Number>().Int32Value();
    request.minX = args.Get("minX").As<Napi::Number>().Int32Value();
    request.maxX = args.Get("maxX").As<Napi::Number>().Int32Value();
    request.minZ = args.Get("minZ").As<Napi::Number>().Int32Value();
    request.maxZ = args.Get("maxZ").As<Napi::Number>().Int32Value();
    request.seeds = readSeeds(info.Env(), args.Get("seeds"));
    std::string error = witchStart(request);
    if (!error.empty()) throw Napi::Error::New(info.Env(), error);
    return info.Env().Undefined();
}

Napi::Object witchStatusToObject(Napi::Env env, const WitchStatus &status)
{
    Napi::Object out = Napi::Object::New(env);
    out.Set("running", status.running);
    out.Set("done", status.done);
    out.Set("paused", status.paused);
    out.Set("current", Napi::Number::New(env, static_cast<double>(status.current)));
    out.Set("total", Napi::Number::New(env, static_cast<double>(status.total)));
    out.Set("seedIndex", status.seedIndex);
    out.Set("seedCount", status.seedCount);
    out.Set("error", status.error);
    Napi::Array hits = Napi::Array::New(env, status.hits.size());
    for (size_t i = 0; i < status.hits.size(); i++) {
        const auto &hit = status.hits[i];
        Napi::Object item = Napi::Object::New(env);
        item.Set("seed", Napi::BigInt::New(env, hit.seed));
        item.Set("x", hit.x);
        item.Set("z", hit.z);
        item.Set("y", hit.y);
        item.Set("dir", hit.dir);
        item.Set("sizeX", hit.sizeX);
        item.Set("sizeZ", hit.sizeZ);
        item.Set("wet", hit.wet);
        item.Set("flooded", hit.flooded);
        item.Set("reject", hit.reject);
        hits.Set(i, item);
    }
    out.Set("hits", hits);
    return out;
}

Napi::Value WitchSearchPoll(const Napi::CallbackInfo &info)
{
    return witchStatusToObject(info.Env(), witchPoll());
}

Napi::Value WitchSearchPause(const Napi::CallbackInfo &info)
{
    witchPause();
    return info.Env().Undefined();
}

Napi::Value WitchSearchResume(const Napi::CallbackInfo &info)
{
    witchResume();
    return info.Env().Undefined();
}

Napi::Value WitchSearchStop(const Napi::CallbackInfo &info)
{
    witchStop();
    return info.Env().Undefined();
}

Napi::Value FlowerFarmStart(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    FlowerRequest request;
    request.mc = args.Get("mc").As<Napi::Number>().Int32Value();
    request.threads = args.Get("threads").As<Napi::Number>().Int32Value();
    request.minX = args.Get("minX").As<Napi::Number>().Int32Value();
    request.maxX = args.Get("maxX").As<Napi::Number>().Int32Value();
    request.minZ = args.Get("minZ").As<Napi::Number>().Int32Value();
    request.maxZ = args.Get("maxZ").As<Napi::Number>().Int32Value();
    request.longSide = args.Get("longSide").As<Napi::Number>().Int32Value();
    request.shortSide = args.Get("shortSide").As<Napi::Number>().Int32Value();
    request.squareOnly = readBool(args, "squareOnly");
    request.fastMode = readBool(args, "fastMode");
    request.bothWildflowers = readBool(args, "bothWildflowers");
    request.requireBasalt = readBool(args, "requireBasalt");
    if (args.Has("flowerCenterMargin")) {
        Napi::Value value = args.Get("flowerCenterMargin");
        if (value.IsNumber()) {
            request.flowerCenterMargin = value.As<Napi::Number>().Int32Value();
        }
    }
    if (args.Has("orientation")) {
        Napi::Value value = args.Get("orientation");
        if (value.IsString()) {
            const std::string axis = value.As<Napi::String>().Utf8Value();
            request.orientation = axis == "horizontal" ? 1 : axis == "vertical" ? 2 : 0;
        } else if (value.IsNumber()) {
            request.orientation = value.As<Napi::Number>().Int32Value();
        }
    }
    request.seeds = readSeeds(info.Env(), args.Get("seeds"));
    std::string error = flowerStart(request);
    if (!error.empty()) throw Napi::Error::New(info.Env(), error);
    return info.Env().Undefined();
}

Napi::Object flowerStatusToObject(Napi::Env env, const FlowerStatus &status)
{
    Napi::Object out = Napi::Object::New(env);
    out.Set("running", status.running);
    out.Set("done", status.done);
    out.Set("paused", status.paused);
    out.Set("phase", status.phase);
    out.Set("current", Napi::Number::New(env, static_cast<double>(status.current)));
    out.Set("total", Napi::Number::New(env, static_cast<double>(status.total)));
    out.Set("phaseCurrent", Napi::Number::New(env, static_cast<double>(status.phaseCurrent)));
    out.Set("phaseTotal", Napi::Number::New(env, static_cast<double>(status.phaseTotal)));
    out.Set("overallCurrent", Napi::Number::New(env, static_cast<double>(status.overallCurrent)));
    out.Set("overallTotal", Napi::Number::New(env, static_cast<double>(status.overallTotal)));
    out.Set("tiled", status.tiled);
    out.Set("tileIndex", status.tileIndex);
    out.Set("tileTotal", status.tileTotal);
    out.Set("pausePending", status.pausePending);
    out.Set("seedIndex", status.seedIndex);
    out.Set("seedCount", status.seedCount);
    out.Set("error", status.error);
    Napi::Array hits = Napi::Array::New(env, status.hits.size());
    for (size_t i = 0; i < status.hits.size(); i++) {
        const auto &hit = status.hits[i];
        Napi::Object item = Napi::Object::New(env);
        item.Set("seed", Napi::BigInt::New(env, hit.seed));
        item.Set("x", hit.x);
        item.Set("z", hit.z);
        item.Set("sideX", hit.sideX);
        item.Set("sideZ", hit.sideZ);
        item.Set("flowerArea", hit.flowerArea);
        item.Set("paleArea", hit.paleArea);
        item.Set("swampArea", hit.swampArea);
        item.Set("flowerX", hit.flowerX);
        item.Set("flowerY", hit.flowerY);
        item.Set("flowerZ", hit.flowerZ);
        item.Set("paleX", hit.paleX);
        item.Set("paleZ", hit.paleZ);
        item.Set("swampX", hit.swampX);
        item.Set("swampZ", hit.swampZ);
        item.Set("orient", hit.orient ? std::string(1, hit.orient) : std::string());
        item.Set("nether", hit.nether);
        item.Set("bonus", hit.bonus);
        hits.Set(i, item);
    }
    out.Set("hits", hits);
    return out;
}

Napi::Value FlowerFarmPoll(const Napi::CallbackInfo &info)
{
    return flowerStatusToObject(info.Env(), flowerPoll());
}

Napi::Value FlowerFarmPause(const Napi::CallbackInfo &info)
{
    flowerPause();
    return info.Env().Undefined();
}

Napi::Value FlowerFarmResume(const Napi::CallbackInfo &info)
{
    flowerResume();
    return info.Env().Undefined();
}

Napi::Value FlowerFarmStop(const Napi::CallbackInfo &info)
{
    flowerStop();
    return info.Env().Undefined();
}

Napi::Value TrialStart(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    TrialRequest request;
    request.generation = args.Get("generation").As<Napi::Number>().Int32Value();
    request.threads = args.Get("threads").As<Napi::Number>().Int32Value();
    const bool anyBounds = args.Has("minX") || args.Has("maxX") || args.Has("minZ") || args.Has("maxZ");
    const bool allBounds = args.Has("minX") && args.Has("maxX") && args.Has("minZ") && args.Has("maxZ");
    if (anyBounds && !allBounds) {
        throw Napi::Error::New(info.Env(), "bad-bounds");
    }
    if (allBounds) {
        request.minX = args.Get("minX").As<Napi::Number>().Int32Value();
        request.maxX = args.Get("maxX").As<Napi::Number>().Int32Value();
        request.minZ = args.Get("minZ").As<Napi::Number>().Int32Value();
        request.maxZ = args.Get("maxZ").As<Napi::Number>().Int32Value();
    } else if (args.Has("side")) {
        // 旧调用兼容：side 表示正方形边长，换算成 [-side/2, -side/2 + side)。
        const int side = args.Get("side").As<Napi::Number>().Int32Value();
        const int min = -side / 2;
        request.minX = min;
        request.maxX = min + side - 1;
        request.minZ = min;
        request.maxZ = min + side - 1;
    }
    request.fullWorld = readBool(args, "fullWorld");
    request.clusterRadius = args.Has("clusterRadius")
        ? args.Get("clusterRadius").As<Napi::Number>().Int32Value()
        : 160;
    request.clusterCircle = args.Has("clusterCircle")
        ? args.Get("clusterCircle").As<Napi::Boolean>().Value()
        : args.Has("clusterSquare") ? !args.Get("clusterSquare").As<Napi::Boolean>().Value() : false;
    request.clusterLongSide = args.Has("clusterLongSide")
        ? args.Get("clusterLongSide").As<Napi::Number>().Int32Value()
        : request.clusterRadius * 2;
    request.clusterShortSide = args.Has("clusterShortSide")
        ? args.Get("clusterShortSide").As<Napi::Number>().Int32Value()
        : request.clusterLongSide;
    request.minStructures = args.Has("minStructures")
        ? args.Get("minStructures").As<Napi::Number>().Int32Value()
        : 2;
    request.minSpawners = args.Has("minSpawners")
        ? args.Get("minSpawners").As<Napi::Number>().Int32Value()
        : 50;
    // 产品联数上限 4；请求可调低，宿主不会再放宽超过 4。
    request.maxStructures = args.Has("maxStructures")
        ? args.Get("maxStructures").As<Napi::Number>().Int32Value()
        : 4;
    request.strictMode = readBool(args, "strictMode");
    request.strictMargin = args.Has("strictMargin")
        ? args.Get("strictMargin").As<Napi::Number>().Int32Value()
        : 0;
    request.limit = args.Has("limit") ? args.Get("limit").As<Napi::Number>().Int32Value() : 1000;
    request.conversionRatio = args.Has("conversionRatio")
        ? args.Get("conversionRatio").As<Napi::Number>().DoubleValue()
        : 1.0 / 6.0;
    request.seeds = readSeeds(info.Env(), args.Get("seeds"));
    std::string error = trialStart(request);
    if (!error.empty()) throw Napi::Error::New(info.Env(), error);
    return info.Env().Undefined();
}

Napi::Object trialStatusToObject(Napi::Env env, const TrialStatus &status)
{
    Napi::Object out = Napi::Object::New(env);
    out.Set("running", status.running);
    out.Set("done", status.done);
    out.Set("paused", status.paused);
    out.Set("pausing", status.pausing);
    out.Set("phase", status.phase);
    out.Set("current", Napi::Number::New(env, static_cast<double>(status.current)));
    out.Set("total", Napi::Number::New(env, static_cast<double>(status.total)));
    out.Set("candidates", Napi::Number::New(env, static_cast<double>(status.candidates)));
    out.Set("layouts", Napi::Number::New(env, static_cast<double>(status.layouts)));
    out.Set("pruned", Napi::Number::New(env, static_cast<double>(status.pruned)));
    out.Set("found", Napi::Number::New(env, static_cast<double>(status.found)));
    out.Set("chunks", Napi::Number::New(env, static_cast<double>(status.chunks)));
    out.Set("elapsedMs", Napi::Number::New(env, status.elapsedMs));
    out.Set("seedIndex", status.seedIndex);
    out.Set("seedCount", status.seedCount);
    out.Set("truncated", status.truncated);
    out.Set("checkpointFailed", status.checkpointFailed);
    out.Set("error", status.error);
    Napi::Array hits = Napi::Array::New(env, status.hits.size());
    for (size_t i = 0; i < status.hits.size(); i++) {
        const auto &hit = status.hits[i];
        Napi::Object item = Napi::Object::New(env);
        item.Set("seed", Napi::BigInt::New(env, hit.seed));
        item.Set("x", hit.x);
        item.Set("z", hit.z);
        item.Set("structures", hit.structures);
        item.Set("spawners", hit.spawners);
        item.Set("fastSpawners", hit.fastSpawners);
        item.Set("slowSpawners", hit.slowSpawners);
        item.Set("converted", hit.converted);
        hits.Set(i, item);
    }
    out.Set("hits", hits);
    return out;
}

Napi::Value TrialPoll(const Napi::CallbackInfo &info)
{
    return trialStatusToObject(info.Env(), trialPoll());
}

Napi::Value TrialPause(const Napi::CallbackInfo &info)
{
    trialPause();
    return info.Env().Undefined();
}

Napi::Value TrialResume(const Napi::CallbackInfo &info)
{
    trialResume();
    return info.Env().Undefined();
}

Napi::Value TrialStop(const Napi::CallbackInfo &info)
{
    trialStop();
    return info.Env().Undefined();
}

/** Per-chamber host-room frames + cage positions from loots for the map overlay. */
Napi::Value TrialChambers(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    Napi::Object args = info[0].As<Napi::Object>();
    const int mc = args.Get("mc").As<Napi::Number>().Int32Value();
    const int64_t seed = readSeed(args.Get("seed"), true);
    Napi::Array requested = args.Get("chambers").As<Napi::Array>();
    // The map requests at most a few dozen per batch; this is a safety valve.
    if (requested.Length() > 256) throw Napi::Error::New(env, "too-many-chambers");

    std::vector<std::pair<int, int>> chambers;
    chambers.reserve(requested.Length());
    for (uint32_t i = 0; i < requested.Length(); i++) {
        Napi::Object item = requested.Get(i).As<Napi::Object>();
        chambers.emplace_back(item.Get("x").As<Napi::Number>().Int32Value(),
                              item.Get("z").As<Napi::Number>().Int32Value());
    }

    const auto details = trialChambers(mc, static_cast<uint64_t>(seed), chambers);
    Napi::Array out = Napi::Array::New(env, details.size());
    for (size_t i = 0; i < details.size(); i++) {
        const auto &detail = details[i];
        Napi::Object item = Napi::Object::New(env);
        item.Set("x", detail.x);
        item.Set("z", detail.z);
        item.Set("chunkX", detail.chunkX);
        item.Set("chunkZ", detail.chunkZ);
        item.Set("exists", detail.exists);
        item.Set("pieces", detail.pieces);
        item.Set("bounds", BoxToObject(env, detail.bounds));
        Napi::Array frames = Napi::Array::New(env, detail.frames.size());
        for (size_t f = 0; f < detail.frames.size(); f++) {
            Napi::Object frame = BoxToObject(env, detail.frames[f].box);
            frame.Set("spawners", detail.frames[f].spawners);
            frame.Set("slowSpawners", detail.frames[f].slowSpawners);
            frames.Set(f, frame);
        }
        item.Set("frames", frames);
        Napi::Array spawners = Napi::Array::New(env, detail.spawners.size());
        for (size_t c = 0; c < detail.spawners.size(); c++) {
            Napi::Object spawner = Napi::Object::New(env);
            spawner.Set("x", detail.spawners[c].x);
            spawner.Set("y", detail.spawners[c].y);
            spawner.Set("z", detail.spawners[c].z);
            spawner.Set("slow", detail.spawners[c].slow);
            spawners.Set(c, spawner);
        }
        item.Set("spawners", spawners);
        Napi::Array pots = Napi::Array::New(env, detail.pots.size());
        for (size_t p = 0; p < detail.pots.size(); p++) {
            Napi::Object pot = Napi::Object::New(env);
            pot.Set("x", detail.pots[p].x);
            pot.Set("y", detail.pots[p].y);
            pot.Set("z", detail.pots[p].z);
            pot.Set("lootSeed", Napi::BigInt::New(env, detail.pots[p].lootSeed));
            pot.Set("sherd", detail.pots[p].sherdBits);
            pot.Set("creator", detail.pots[p].creator);
            pots.Set(p, pot);
        }
        item.Set("pots", pots);
        out.Set(i, item);
    }
    return out;
}

/**
 * Portal room location and eye counts for strongholds.
 *
 * args: { mc, seed, portals: [{x, z}] } — the stronghold start points as the
 * map's `structures` op reported them.
 *
 * Note there is deliberately no Y in the payload: cubiomes does not model the
 * vertical placement of 1.13+ stronghold pieces, so a Y would be a guess.
 */
Napi::Value StrongholdPortals(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    Napi::Object args = info[0].As<Napi::Object>();
    const int mc = args.Get("mc").As<Napi::Number>().Int32Value();
    const int64_t seed = readSeed(args.Get("seed"), true);
    Napi::Array requested = args.Get("portals").As<Napi::Array>();
    // The map requests one batch per viewport refresh; this is a safety valve.
    if (requested.Length() > 256) throw Napi::Error::New(env, "too-many-portals");

    std::vector<std::pair<int, int> > starts;
    starts.reserve(requested.Length());
    for (uint32_t i = 0; i < requested.Length(); i++) {
        Napi::Object item = requested.Get(i).As<Napi::Object>();
        starts.emplace_back(item.Get("x").As<Napi::Number>().Int32Value(),
                            item.Get("z").As<Napi::Number>().Int32Value());
    }

    const auto list = strongholdPortals(mc, static_cast<uint64_t>(seed), starts);
    Napi::Array out = Napi::Array::New(env, list.size());
    for (size_t i = 0; i < list.size(); i++) {
        const StrongholdPortalInfo &p = list[i];
        Napi::Object item = Napi::Object::New(env);
        item.Set("x", p.x);
        item.Set("z", p.z);
        item.Set("chunkX", p.chunkX);
        item.Set("chunkZ", p.chunkZ);
        item.Set("ok", p.ok);
        item.Set("truncated", p.truncated);
        item.Set("pieces", p.pieces);
        if (p.ok) {
            item.Set("portalX", p.portalX);
            item.Set("portalZ", p.portalZ);
            // World Y of the portal frame; exact (see stronghold_detail.h).
            item.Set("portalY", p.portalY);
            item.Set("roomMinY", p.roomMinY);
            item.Set("roomMaxY", p.roomMaxY);
            item.Set("yExact", p.yExact);
            Napi::Object frame = Napi::Object::New(env);
            frame.Set("minX", p.frameMinX);
            frame.Set("minZ", p.frameMinZ);
            frame.Set("maxX", p.frameMaxX);
            frame.Set("maxZ", p.frameMaxZ);
            item.Set("frame", frame);
            Napi::Object footprint = Napi::Object::New(env);
            footprint.Set("minX", p.footprintMinX);
            footprint.Set("minZ", p.footprintMinZ);
            footprint.Set("maxX", p.footprintMaxX);
            footprint.Set("maxZ", p.footprintMaxZ);
            footprint.Set("area", p.footprintArea);
            item.Set("footprint", footprint);
        }
        // null (not 0) when the version predates the salt config, so the UI can
        // tell "no eyes" apart from "not modelled".
        if (p.eyes < 0) item.Set("eyes", env.Null());
        else item.Set("eyes", p.eyes);
        out.Set(i, item);
    }
    return out;
}

Napi::Value GeodeStart(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    GeodeRequest request;
    request.version = args.Has("version") ? args.Get("version").As<Napi::String>().Utf8Value() : "26.4";
    request.threads = args.Has("threads") ? args.Get("threads").As<Napi::Number>().Int32Value() : 8;
    request.model = args.Has("model") ? args.Get("model").As<Napi::String>().Utf8Value() : "terrain";
    const bool anyBounds = args.Has("minX") || args.Has("maxX") || args.Has("minZ") || args.Has("maxZ");
    const bool allBounds = args.Has("minX") && args.Has("maxX") && args.Has("minZ") && args.Has("maxZ");
    if (anyBounds && !allBounds) {
        throw Napi::Error::New(info.Env(), "bad-bounds");
    }
    if (allBounds) {
        request.minX = args.Get("minX").As<Napi::Number>().Int32Value();
        request.maxX = args.Get("maxX").As<Napi::Number>().Int32Value();
        request.minZ = args.Get("minZ").As<Napi::Number>().Int32Value();
        request.maxZ = args.Get("maxZ").As<Napi::Number>().Int32Value();
    } else if (args.Has("side")) {
        const int side = args.Get("side").As<Napi::Number>().Int32Value();
        const int min = -side / 2;
        request.minX = min;
        request.maxX = min + side - 1;
        request.minZ = min;
        request.maxZ = min + side - 1;
    }
    request.fullWorld = readBool(args, "fullWorld");
    request.tickRadius = args.Has("tickRadius") ? args.Get("tickRadius").As<Napi::Number>().Int32Value() : 128;
    request.simulationDistance = args.Has("simulationDistance")
        ? args.Get("simulationDistance").As<Napi::Number>().Int32Value()
        : 10;
    request.minGeodes = args.Has("minGeodes") ? args.Get("minGeodes").As<Napi::Number>().Int32Value() : 1;
    request.minBudding = args.Has("minBudding") ? args.Get("minBudding").As<Napi::Number>().Int32Value() : 1;
    request.autoBudget = args.Has("autoBudget") ? args.Get("autoBudget").As<Napi::Boolean>().Value() : true;
    request.budget = args.Has("budget") ? args.Get("budget").As<Napi::Number>().Int32Value() : 0;
    request.verifyTop = args.Has("verifyTop") ? args.Get("verifyTop").As<Napi::Number>().Int32Value() : 0;
    request.writeOrder = args.Has("writeOrder") && args.Get("writeOrder").IsString()
                             ? args.Get("writeOrder").As<Napi::String>().Utf8Value()
                             : "max";
    request.allowGpu = args.Has("allowGpu") ? args.Get("allowGpu").As<Napi::Boolean>().Value() : true;
    request.resume = args.Has("resume") ? args.Get("resume").As<Napi::Boolean>().Value() : true;
    request.seeds = readSeeds(info.Env(), args.Get("seeds"));
    std::string error = geodeStart(request);
    if (!error.empty()) throw Napi::Error::New(info.Env(), error);
    return info.Env().Undefined();
}

Napi::Object geodeStatusToObject(Napi::Env env, const GeodeStatus &status)
{
    Napi::Object out = Napi::Object::New(env);
    out.Set("running", status.running);
    out.Set("done", status.done);
    out.Set("paused", status.paused);
    out.Set("pausing", status.pausing);
    out.Set("stopping", status.stopping);
    out.Set("stopped", status.stopped);
    out.Set("truncated", status.truncated);
    out.Set("phase", status.phase);
    out.Set("phaseIndex", status.phaseIndex);
    out.Set("phaseCount", status.phaseCount);
    out.Set("current", Napi::Number::New(env, static_cast<double>(status.current)));
    out.Set("total", Napi::Number::New(env, static_cast<double>(status.total)));
    out.Set("verifyDone", Napi::Number::New(env, static_cast<double>(status.verifyDone)));
    out.Set("verifyTotal", Napi::Number::New(env, static_cast<double>(status.verifyTotal)));
    out.Set("verified", status.verified);
    out.Set("verifyMismatch", status.verifyMismatch);
    out.Set("seedIndex", status.seedIndex);
    out.Set("seedCount", status.seedCount);
    out.Set("autoBudget", status.autoBudget);
    out.Set("prefilter", status.prefilter);
    out.Set("resumed", status.resumed);
    out.Set("etaSeconds", status.etaSeconds);
    out.Set("scanBackend", status.scanBackend);
    out.Set("approximate", status.approximate);
    out.Set("backend", status.backend);
    out.Set("gpuReason", status.gpuReason);
    out.Set("gpuDevice", status.gpuDevice);
    out.Set("elapsedMs", status.elapsedMs);
    out.Set("error", status.error);
    Napi::Array hits = Napi::Array::New(env, status.hits.size());
    for (size_t i = 0; i < status.hits.size(); i++) {
        const auto &hit = status.hits[i];
        Napi::Object item = Napi::Object::New(env);
        item.Set("seed", Napi::BigInt::New(env, hit.seed));
        item.Set("x", hit.x);
        item.Set("z", hit.z);
        item.Set("budding", hit.budding);
        item.Set("geodes", hit.geodes);
        item.Set("verified", hit.verified);
        item.Set("listedBudding", hit.listedBudding);
        item.Set("listedGeodes", hit.listedGeodes);
        item.Set("buddingEstimate", hit.buddingEstimate);
        item.Set("buddingUpper", hit.buddingUpper);
        item.Set("buddingLower", hit.buddingLower);
        item.Set("buddingLowerRealistic", hit.buddingLowerRealistic);
        hits.Set(i, item);
    }
    out.Set("hits", hits);
    return out;
}

Napi::Value GeodePoll(const Napi::CallbackInfo &info)
{
    return geodeStatusToObject(info.Env(), geodePoll());
}

Napi::Value GeodePause(const Napi::CallbackInfo &info)
{
    geodePause();
    return info.Env().Undefined();
}

Napi::Value GeodeResume(const Napi::CallbackInfo &info)
{
    geodeResume();
    return info.Env().Undefined();
}

Napi::Value GeodeStop(const Napi::CallbackInfo &info)
{
    geodeStop();
    return info.Env().Undefined();
}

Napi::Value GeodeChunk(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    Napi::Object args = info[0].As<Napi::Object>();
    const std::string version = args.Has("version") ? args.Get("version").As<Napi::String>().Utf8Value() : "26.4";
    const int64_t seed = readSeed(args.Get("seed"), true);
    const int x = args.Get("x").As<Napi::Number>().Int32Value();
    const int z = args.Get("z").As<Napi::Number>().Int32Value();
    GeodeChunkSummary summary;
    try {
        summary = geodeChunkSummary(version, seed, x, z);
    } catch (...) {
        summary = {};
        summary.ok = false;
        summary.exists = false;
    }
    Napi::Object out = Napi::Object::New(env);
    out.Set("ok", summary.ok);
    out.Set("exists", summary.exists);
    out.Set("budding", summary.budding);
    out.Set("buddingRealistic", summary.buddingRealistic);
    out.Set("buddingLower", summary.buddingLower);
    return out;
}

Napi::Value RiverVersions(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    const std::vector<RiverVersionEntry> entries = riverVersions();
    Napi::Array out = Napi::Array::New(env, entries.size());
    for (size_t i = 0; i < entries.size(); i++) {
        Napi::Object item = Napi::Object::New(env);
        item.Set("label", Napi::String::New(env, entries[i].label ? entries[i].label : ""));
        item.Set("mc", entries[i].mc);
        out.Set(i, item);
    }
    return out;
}

Napi::Value RiverSearchStart(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    RiverRequest request;
    request.mc = args.Get("mc").As<Napi::Number>().Int32Value();
    request.threads = args.Get("threads").As<Napi::Number>().Int32Value();
    request.minScore = args.Get("minScore").As<Napi::Number>().Int32Value();
    /* 三字段门槛（S1/S3）：缺省 -1 表示未启用。 */
    if (args.Has("minRiverArea")) {
        request.minRiverArea = args.Get("minRiverArea").As<Napi::Number>().Int32Value();
    }
    if (args.Has("minCaveArea")) {
        request.minCaveArea = args.Get("minCaveArea").As<Napi::Number>().Int32Value();
    }
    /* 折算系数：缺省 0 = 未传，由宿主填默认 4880/7011。 */
    if (args.Has("caveConversion")) {
        request.caveConversion = args.Get("caveConversion").As<Napi::Number>().DoubleValue();
    }
    /* Y 窗口：前端已按挂机Y±24 裁剪；缺省保持旧行为。 */
    if (args.Has("yMin")) request.yMin = args.Get("yMin").As<Napi::Number>().Int32Value();
    if (args.Has("yMax")) request.yMax = args.Get("yMax").As<Napi::Number>().Int32Value();
    request.y = args.Get("y").As<Napi::Number>().Int32Value();
    /* 模式：pureRiver 优先；未给时沿用旧的 calcCave。 */
    request.pureRiver = readBool(args, "pureRiver");
    request.calcCave = args.Has("calcCave") ? readBool(args, "calcCave") : !request.pureRiver;
    request.minX = args.Get("minX").As<Napi::Number>().Int32Value();
    request.maxX = args.Get("maxX").As<Napi::Number>().Int32Value();
    request.minZ = args.Get("minZ").As<Napi::Number>().Int32Value();
    request.maxZ = args.Get("maxZ").As<Napi::Number>().Int32Value();
    request.seeds = readSeeds(info.Env(), args.Get("seeds"));
    std::string error = riverStart(request);
    if (!error.empty()) throw Napi::Error::New(info.Env(), error);
    return info.Env().Undefined();
}

Napi::Object riverStatusToObject(Napi::Env env, const RiverStatus &status)
{
    Napi::Object out = Napi::Object::New(env);
    out.Set("running", status.running);
    out.Set("done", status.done);
    out.Set("paused", status.paused);
    out.Set("stage", status.stage);
    out.Set("current", Napi::Number::New(env, static_cast<double>(status.current)));
    out.Set("total", Napi::Number::New(env, static_cast<double>(status.total)));
    out.Set("seedIndex", status.seedIndex);
    out.Set("seedCount", status.seedCount);
    out.Set("error", status.error);
    /* 动态分母：本配置（已按挂机Y±24 裁剪）下的球壳层均格数。 */
    out.Set("fullArea", status.fullArea);
    Napi::Array warnings = Napi::Array::New(env, status.warnings.size());
    for (size_t i = 0; i < status.warnings.size(); i++) {
        Napi::Object item = Napi::Object::New(env);
        item.Set("code", status.warnings[i].code);
        item.Set("text", status.warnings[i].text);
        warnings.Set(i, item);
    }
    out.Set("warnings", warnings);
    /* 结果卡口径：溶洞模式第一行显示等效溶洞面积，纯河流模式显示等效河流面积。 */
    out.Set("pureRiver", status.pureRiver);
    out.Set("caveConversion", Napi::Number::New(env, status.caveConversion));
    Napi::Array hits = Napi::Array::New(env, status.hits.size());
    for (size_t i = 0; i < status.hits.size(); i++) {
        const auto &hit = status.hits[i];
        Napi::Object item = Napi::Object::New(env);
        item.Set("seed", Napi::BigInt::New(env, hit.seed));
        item.Set("x", hit.x);
        item.Set("z", hit.z);
        item.Set("sampleY", hit.sampleY);
        item.Set("river", hit.river);
        item.Set("cave", hit.cave);
        item.Set("rawRiver", hit.rawRiver);
        item.Set("rawCave", Napi::Number::New(env, static_cast<double>(hit.rawCave)));
        item.Set("layers", hit.layers);
        item.Set("score", hit.score);
        item.Set("hasCave", hit.hasCave);
        hits.Set(i, item);
    }
    out.Set("hits", hits);
    return out;
}

Napi::Value RiverSearchPoll(const Napi::CallbackInfo &info)
{
    return riverStatusToObject(info.Env(), riverPoll());
}

Napi::Value RiverSearchPause(const Napi::CallbackInfo &info)
{
    riverPause();
    return info.Env().Undefined();
}

Napi::Value RiverSearchResume(const Napi::CallbackInfo &info)
{
    riverResume();
    return info.Env().Undefined();
}

Napi::Value RiverSearchStop(const Napi::CallbackInfo &info)
{
    riverStop();
    return info.Env().Undefined();
}

Napi::Value FortressSearchStart(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    FortressRequest request;
    request.mc = args.Get("mc").As<Napi::Number>().Int32Value();
    request.threads = args.Get("threads").As<Napi::Number>().Int32Value();
    request.mode = args.Get("mode").As<Napi::Number>().Int32Value();
    request.crossFilter = args.Has("crossFilter") ? args.Get("crossFilter").As<Napi::Number>().Int32Value() : 2;
    request.minLong = args.Has("minLong") ? args.Get("minLong").As<Napi::Number>().Int32Value() : 0;
    request.minShort = args.Has("minShort") ? args.Get("minShort").As<Napi::Number>().Int32Value() : 0;
    request.minHeight = args.Has("minHeight") ? args.Get("minHeight").As<Napi::Number>().Int32Value() : 16;
    request.skipBiomeFilter = args.Has("skipBiomeFilter") && args.Get("skipBiomeFilter").As<Napi::Boolean>().Value() ? 1 : 0;
    request.minX = args.Get("minX").As<Napi::Number>().Int32Value();
    request.maxX = args.Get("maxX").As<Napi::Number>().Int32Value();
    request.minZ = args.Get("minZ").As<Napi::Number>().Int32Value();
    request.maxZ = args.Get("maxZ").As<Napi::Number>().Int32Value();
    request.seeds = readSeeds(info.Env(), args.Get("seeds"));
    std::string error = fortressStart(request);
    if (!error.empty()) throw Napi::Error::New(info.Env(), error);
    return info.Env().Undefined();
}

Napi::Object fortressStatusToObject(Napi::Env env, const FortressStatus &status)
{
    Napi::Object out = Napi::Object::New(env);
    out.Set("running", status.running);
    out.Set("done", status.done);
    out.Set("paused", status.paused);
    out.Set("current", Napi::Number::New(env, static_cast<double>(status.current)));
    out.Set("total", Napi::Number::New(env, static_cast<double>(status.total)));
    out.Set("seedIndex", status.seedIndex);
    out.Set("seedCount", status.seedCount);
    out.Set("error", status.error);
    Napi::Array hits = Napi::Array::New(env, status.hits.size());
    for (size_t i = 0; i < status.hits.size(); i++) {
        const auto &hit = status.hits[i];
        Napi::Object item = Napi::Object::New(env);
        item.Set("seed", Napi::BigInt::New(env, hit.seed));
        item.Set("x", hit.x);
        item.Set("y", hit.y);
        item.Set("z", hit.z);
        item.Set("crossings", hit.crossings);
        item.Set("spanX", hit.spanX);
        item.Set("spanY", hit.spanY);
        item.Set("spanZ", hit.spanZ);
        item.Set("area", hit.area);
        hits.Set(i, item);
    }
    out.Set("hits", hits);
    return out;
}

Napi::Value FortressSearchPoll(const Napi::CallbackInfo &info)
{
    return fortressStatusToObject(info.Env(), fortressPoll());
}

Napi::Value FortressSearchPause(const Napi::CallbackInfo &info)
{
    fortressPause();
    return info.Env().Undefined();
}

Napi::Value FortressSearchResume(const Napi::CallbackInfo &info)
{
    fortressResume();
    return info.Env().Undefined();
}

Napi::Value FortressSearchStop(const Napi::CallbackInfo &info)
{
    fortressStop();
    return info.Env().Undefined();
}

Napi::Object monumentStatusToObject(Napi::Env env, const MonumentStatus &status)
{
    Napi::Object out = Napi::Object::New(env);
    out.Set("running", status.running);
    out.Set("done", status.done);
    out.Set("paused", status.paused);
    out.Set("current", Napi::Number::New(env, static_cast<double>(status.current)));
    out.Set("total", Napi::Number::New(env, static_cast<double>(status.total)));
    out.Set("seedIndex", status.seedIndex);
    out.Set("seedCount", status.seedCount);
    out.Set("error", status.error);
    Napi::Array hits = Napi::Array::New(env, status.hits.size());
    for (size_t i = 0; i < status.hits.size(); i++) {
        const auto &hit = status.hits[i];
        Napi::Object item = Napi::Object::New(env);
        item.Set("seed", Napi::BigInt::New(env, hit.seed));
        item.Set("x", hit.x);
        item.Set("z", hit.z);
        item.Set("dx", hit.dx);
        item.Set("dz", hit.dz);
        item.Set("count", hit.count);
        item.Set("area", hit.area);
        item.Set("lowEfficiency", hit.lowEfficiency);
        item.Set("oceanType", hit.oceanType);
        item.Set("oceanTypes", hit.oceanTypes);
        item.Set("x2", hit.x2);
        item.Set("z2", hit.z2);
        item.Set("singleX", hit.singleX);
        item.Set("singleZ", hit.singleZ);
        item.Set("singleArea", hit.singleArea);
        item.Set("areaMax", hit.areaMax);
        item.Set("areaMaxX", hit.areaMaxX);
        item.Set("areaMaxZ", hit.areaMaxZ);
        item.Set("dual", hit.dual);
        item.Set("mode", hit.mode);
        hits.Set(i, item);
    }
    out.Set("hits", hits);
    return out;
}

Napi::Value MultiMonumentSearchStart(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    MultiMonumentRequest request;
    request.mc = args.Get("mc").As<Napi::Number>().Int32Value();
    request.threads = args.Get("threads").As<Napi::Number>().Int32Value();
    request.level = args.Get("level").As<Napi::Number>().Int32Value();
    request.biomeCheck = args.Has("biomeCheck") ? readBool(args, "biomeCheck") : true;
    request.minGroupArea = args.Has("minGroupArea") ? args.Get("minGroupArea").As<Napi::Number>().Int32Value() : 6728;
    request.searchModes = args.Has("searchModes") ? args.Get("searchModes").As<Napi::Number>().Int32Value() : 1;
    request.filterMode = args.Has("filterMode") ? args.Get("filterMode").As<Napi::Number>().Int32Value() : 0;
    request.minX = args.Get("minX").As<Napi::Number>().Int32Value();
    request.maxX = args.Get("maxX").As<Napi::Number>().Int32Value();
    request.minZ = args.Get("minZ").As<Napi::Number>().Int32Value();
    request.maxZ = args.Get("maxZ").As<Napi::Number>().Int32Value();
    request.seeds = readSeeds(info.Env(), args.Get("seeds"));
    std::string error = multiMonumentStart(request);
    if (!error.empty()) throw Napi::Error::New(info.Env(), error);
    return info.Env().Undefined();
}

Napi::Value MultiMonumentSearchPoll(const Napi::CallbackInfo &info)
{
    return monumentStatusToObject(info.Env(), multiMonumentPoll());
}

Napi::Value MultiMonumentSearchPause(const Napi::CallbackInfo &info)
{
    multiMonumentPause();
    return info.Env().Undefined();
}

Napi::Value MultiMonumentSearchResume(const Napi::CallbackInfo &info)
{
    multiMonumentResume();
    return info.Env().Undefined();
}

Napi::Value MultiMonumentSearchStop(const Napi::CallbackInfo &info)
{
    multiMonumentStop();
    return info.Env().Undefined();
}

Napi::Value DoubleMonumentSearchStart(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    DoubleMonumentRequest request;
    request.mc = args.Get("mc").As<Napi::Number>().Int32Value();
    request.threads = args.Get("threads").As<Napi::Number>().Int32Value();
    request.biomeCheck = args.Has("biomeCheck") ? readBool(args, "biomeCheck") : true;
    request.minX = args.Get("minX").As<Napi::Number>().Int32Value();
    request.maxX = args.Get("maxX").As<Napi::Number>().Int32Value();
    request.minZ = args.Get("minZ").As<Napi::Number>().Int32Value();
    request.maxZ = args.Get("maxZ").As<Napi::Number>().Int32Value();
    request.seeds = readSeeds(info.Env(), args.Get("seeds"));
    std::string error = doubleMonumentStart(request);
    if (!error.empty()) throw Napi::Error::New(info.Env(), error);
    return info.Env().Undefined();
}

Napi::Value DoubleMonumentSearchPoll(const Napi::CallbackInfo &info)
{
    return monumentStatusToObject(info.Env(), doubleMonumentPoll());
}

Napi::Value DoubleMonumentSearchPause(const Napi::CallbackInfo &info)
{
    doubleMonumentPause();
    return info.Env().Undefined();
}

Napi::Value DoubleMonumentSearchResume(const Napi::CallbackInfo &info)
{
    doubleMonumentResume();
    return info.Env().Undefined();
}

Napi::Value DoubleMonumentSearchStop(const Napi::CallbackInfo &info)
{
    doubleMonumentStop();
    return info.Env().Undefined();
}

std::vector<std::string> readSeedTexts(Napi::Env env, const Napi::Value &value)
{
    std::vector<std::string> seeds;
    if (value.IsArray()) {
        Napi::Array arr = value.As<Napi::Array>();
        for (uint32_t i = 0; i < arr.Length(); i++) {
            std::string line = arr.Get(i).As<Napi::String>().Utf8Value();
            if (!line.empty()) seeds.push_back(line);
        }
        return seeds;
    }
    if (!value.IsString()) throw Napi::TypeError::New(env, "bad-seed");
    std::string text = value.As<Napi::String>().Utf8Value();
    size_t start = 0;
    while (start <= text.size()) {
        size_t end = text.find_first_of("\r\n", start);
        std::string line = text.substr(start, end == std::string::npos ? std::string::npos : end - start);
        if (!line.empty()) seeds.push_back(line);
        if (end == std::string::npos) break;
        start = end + 1;
    }
    return seeds;
}

Napi::Value NoSlimeStart(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    NoSlimeRequest request;
    request.mc = args.Get("mc").As<Napi::Number>().Int32Value();
    request.threads = args.Get("threads").As<Napi::Number>().Int32Value();
    request.biomeY = args.Has("biomeY") ? args.Get("biomeY").As<Napi::Number>().Int32Value() : -63;
    request.minArea = args.Has("minArea") ? args.Get("minArea").As<Napi::Number>().Int32Value() : 0;
    request.maxResults = args.Has("maxResults") ? args.Get("maxResults").As<Napi::Number>().Int32Value() : 100;
    request.candidateLimit = args.Has("candidateLimit") ? args.Get("candidateLimit").As<Napi::Number>().Int32Value() : 0;
    request.minX = args.Get("minX").As<Napi::Number>().Int32Value();
    request.maxX = args.Get("maxX").As<Napi::Number>().Int32Value();
    request.minZ = args.Get("minZ").As<Napi::Number>().Int32Value();
    request.maxZ = args.Get("maxZ").As<Napi::Number>().Int32Value();
    request.outer = args.Has("outer") ? args.Get("outer").As<Napi::Number>().Int32Value() : 0;
    request.outerSquare = args.Has("outerSquare")
                              ? (args.Get("outerSquare").As<Napi::Boolean>().Value() ? 1 : 0)
                              : 0;
    request.excludeInner = args.Has("excludeInner")
                               ? (args.Get("excludeInner").As<Napi::Boolean>().Value() ? 1 : 0)
                               : 1;
    request.seeds = readSeeds(info.Env(), args.Get("seeds"));
    if (args.Has("avoidIds") && args.Get("avoidIds").IsArray()) {
        Napi::Array arr = args.Get("avoidIds").As<Napi::Array>();
        for (uint32_t i = 0; i < arr.Length(); i++) {
            request.avoidIds.push_back(arr.Get(i).As<Napi::Number>().Int32Value());
        }
    }
    std::string error = noslimeStart(request);
    if (!error.empty()) throw Napi::Error::New(info.Env(), error);
    return info.Env().Undefined();
}

Napi::Object noslimeStatusToObject(Napi::Env env, const NoSlimeStatus &status)
{
    Napi::Object out = Napi::Object::New(env);
    out.Set("running", status.running);
    out.Set("done", status.done);
    out.Set("paused", status.paused);
    out.Set("stage", status.stage);
    out.Set("current", Napi::Number::New(env, static_cast<double>(status.current)));
    out.Set("total", Napi::Number::New(env, static_cast<double>(status.total)));
    out.Set("elapsedMs", Napi::Number::New(env, static_cast<double>(status.elapsedMs)));
    out.Set("seedIndex", status.seedIndex);
    out.Set("seedCount", status.seedCount);
    out.Set("error", status.error);
    Napi::Array hits = Napi::Array::New(env, status.hits.size());
    for (size_t i = 0; i < status.hits.size(); i++) {
        const auto &hit = status.hits[i];
        Napi::Object item = Napi::Object::New(env);
        item.Set("seed", Napi::BigInt::New(env, hit.seed));
        item.Set("x", hit.x);
        item.Set("z", hit.z);
        item.Set("area", hit.area);
        item.Set("slime", hit.slime);
        item.Set("chunks", hit.chunks);
        item.Set("avoidX", hit.avoidX);
        item.Set("avoidY", hit.avoidY);
        hits.Set(i, item);
    }
    out.Set("hits", hits);
    return out;
}

Napi::Value NoSlimePoll(const Napi::CallbackInfo &info)
{
    return noslimeStatusToObject(info.Env(), noslimePoll());
}

Napi::Value NoSlimePause(const Napi::CallbackInfo &info)
{
    noslimePause();
    return info.Env().Undefined();
}

Napi::Value NoSlimeResume(const Napi::CallbackInfo &info)
{
    noslimeResume();
    return info.Env().Undefined();
}

Napi::Value NoSlimeStop(const Napi::CallbackInfo &info)
{
    noslimeStop();
    return info.Env().Undefined();
}

Napi::Value NoSlimeListBiomes(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    const int mc = args.Get("mc").As<Napi::Number>().Int32Value();
    auto list = noslimeListBiomes(mc);
    Napi::Array out = Napi::Array::New(info.Env(), list.size());
    for (size_t i = 0; i < list.size(); i++) {
        Napi::Object item = Napi::Object::New(info.Env());
        item.Set("id", list[i].id);
        item.Set("name", list[i].name);
        out.Set(i, item);
    }
    return out;
}

Napi::Value DungeonStart(const Napi::CallbackInfo &info)
{
    Napi::Object args = info[0].As<Napi::Object>();
    DungeonRequest request;
    request.seeds = readSeedTexts(info.Env(), args.Get("seeds"));
    request.version = args.Has("version") ? args.Get("version").As<Napi::String>().Utf8Value() : "1.21.1";
    request.minX = args.Get("minX").As<Napi::Number>().Int32Value();
    request.maxX = args.Get("maxX").As<Napi::Number>().Int32Value();
    request.minZ = args.Get("minZ").As<Napi::Number>().Int32Value();
    request.maxZ = args.Get("maxZ").As<Napi::Number>().Int32Value();
    request.threads = args.Has("threads") ? args.Get("threads").As<Napi::Number>().Int32Value() : 0;
    request.tileBlocks = args.Has("tileBlocks") ? args.Get("tileBlocks").As<Napi::Number>().Int32Value() : 2048;
    request.mode = args.Has("mode") ? args.Get("mode").As<Napi::Number>().Int32Value() : 0;
    request.minLinks = args.Has("minLinks") ? args.Get("minLinks").As<Napi::Number>().Int32Value() : 2;
    request.allowSkeleton = !args.Has("allowSkeleton") || readBool(args, "allowSkeleton");
    request.allowZombie = !args.Has("allowZombie") || readBool(args, "allowZombie");
    request.allowSpider = !args.Has("allowSpider") || readBool(args, "allowSpider");
    request.allowCaveSpider = !args.Has("allowCaveSpider") || readBool(args, "allowCaveSpider");
    request.allowNormal = !args.Has("allowNormal") || readBool(args, "allowNormal");
    request.allowDeep = !args.Has("allowDeep") || readBool(args, "allowDeep");
    request.sourceDungeon = !args.Has("sourceDungeon") || readBool(args, "sourceDungeon");
    request.sourceMineshaft = !args.Has("sourceMineshaft") || readBool(args, "sourceMineshaft");
    std::string error = dungeonStart(request);
    if (!error.empty()) throw Napi::Error::New(info.Env(), error);
    return info.Env().Undefined();
}

Napi::Object dungeonStatusToObject(Napi::Env env, const DungeonStatus &status)
{
    Napi::Object out = Napi::Object::New(env);
    out.Set("running", status.running);
    out.Set("done", status.done);
    out.Set("paused", status.paused);
    out.Set("pausePending", status.pausePending);
    out.Set("tiled", status.tiled);
    out.Set("tileIndex", status.tileIndex);
    out.Set("tileTotal", status.tileTotal);
    out.Set("seedIndex", status.seedIndex);
    out.Set("seedCount", status.seedCount);
    out.Set("error", status.error);
    Napi::Array hits = Napi::Array::New(env, status.hits.size());
    for (size_t i = 0; i < status.hits.size(); i++) {
        const auto &hit = status.hits[i];
        Napi::Object item = Napi::Object::New(env);
        item.Set("seed", hit.seed);
        item.Set("x", hit.x);
        item.Set("y", hit.y);
        item.Set("z", hit.z);
        item.Set("xr", hit.xr);
        item.Set("zr", hit.zr);
        item.Set("mob", hit.mob);
        item.Set("layer", hit.layer);
        item.Set("source", hit.source);
        item.Set("cluster", hit.cluster);
        item.Set("links", hit.links);
        item.Set("originDistance", hit.originDistance);
        Napi::Array spawners = Napi::Array::New(env, hit.spawners.size());
        for (size_t j = 0; j < hit.spawners.size(); j++) {
            const auto &spawner = hit.spawners[j];
            Napi::Object row = Napi::Object::New(env);
            row.Set("x", spawner.x);
            row.Set("y", spawner.y);
            row.Set("z", spawner.z);
            row.Set("xr", spawner.xr);
            row.Set("zr", spawner.zr);
            row.Set("mob", spawner.mob);
            row.Set("layer", spawner.layer);
            row.Set("source", spawner.source);
            spawners.Set(j, row);
        }
        item.Set("spawners", spawners);
        hits.Set(i, item);
    }
    out.Set("hits", hits);
    return out;
}

Napi::Value DungeonPoll(const Napi::CallbackInfo &info)
{
    return dungeonStatusToObject(info.Env(), dungeonPoll());
}

Napi::Value DungeonPause(const Napi::CallbackInfo &info)
{
    dungeonPause();
    return info.Env().Undefined();
}

Napi::Value DungeonResume(const Napi::CallbackInfo &info)
{
    dungeonResume();
    return info.Env().Undefined();
}

Napi::Value DungeonStop(const Napi::CallbackInfo &info)
{
    dungeonStop();
    return info.Env().Undefined();
}

Napi::Value DungeonVersions(const Napi::CallbackInfo &info)
{
    auto list = dungeonVersions();
    Napi::Array out = Napi::Array::New(info.Env(), list.size());
    for (size_t i = 0; i < list.size(); i++) out.Set(i, list[i]);
    return out;
}

Napi::Object Init(Napi::Env env, Napi::Object exports)
{
    exports.Set("versions", Napi::Function::New(env, Versions));
    exports.Set("features", Napi::Function::New(env, Features));
    exports.Set("overlayCapability", Napi::Function::New(env, OverlayCapabilityOp));
    exports.Set("ancientCityChests", Napi::Function::New(env, AncientCityChests));
    exports.Set("lootChests", Napi::Function::New(env, LootChestsOp));
    exports.Set("monumentSponge", Napi::Function::New(env, MonumentSpongeOp));
    exports.Set("renderTile", Napi::Function::New(env, RenderTile));
    exports.Set("renderTiles", Napi::Function::New(env, RenderTiles));
    exports.Set("slimeMask", Napi::Function::New(env, SlimeMask));
    exports.Set("biomeAt", Napi::Function::New(env, BiomeAt));
    exports.Set("listBiomeColors", Napi::Function::New(env, ListBiomeColors));
    exports.Set("setBiomeColor", Napi::Function::New(env, SetBiomeColor));
    exports.Set("setBiomeColors", Napi::Function::New(env, SetBiomeColors));
    exports.Set("resetBiomeColors", Napi::Function::New(env, ResetBiomeColors));
    exports.Set("dimBiomeColors", Napi::Function::New(env, DimBiomeColors));
    exports.Set("applyBiomeColorText", Napi::Function::New(env, ApplyBiomeColorText));
    exports.Set("setBiomeHighlight", Napi::Function::New(env, SetBiomeHighlight));
    exports.Set("structures", Napi::Function::New(env, Structures));
    exports.Set("structureBounds", Napi::Function::New(env, StructureBounds));
    exports.Set("swampHutHeight", Napi::Function::New(env, SwampHutHeight));
    exports.Set("weirdness", Napi::Function::New(env, Weirdness));
    exports.Set("lowySupports", Napi::Function::New(env, Supports));
    exports.Set("searchStart", Napi::Function::New(env, SearchStart));
    exports.Set("searchPoll", Napi::Function::New(env, SearchPoll));
    exports.Set("searchPause", Napi::Function::New(env, SearchPause));
    exports.Set("searchResume", Napi::Function::New(env, SearchResume));
    exports.Set("searchStop", Napi::Function::New(env, SearchStop));
    exports.Set("slimeFarmStart", Napi::Function::New(env, SlimeFarmStart));
    exports.Set("slimeFarmPoll", Napi::Function::New(env, SlimeFarmPoll));
    exports.Set("slimeFarmPause", Napi::Function::New(env, SlimeFarmPause));
    exports.Set("slimeFarmResume", Napi::Function::New(env, SlimeFarmResume));
    exports.Set("slimeFarmStop", Napi::Function::New(env, SlimeFarmStop));
    exports.Set("witchSearchStart", Napi::Function::New(env, WitchSearchStart));
    exports.Set("witchSearchPoll", Napi::Function::New(env, WitchSearchPoll));
    exports.Set("witchSearchPause", Napi::Function::New(env, WitchSearchPause));
    exports.Set("witchSearchResume", Napi::Function::New(env, WitchSearchResume));
    exports.Set("witchSearchStop", Napi::Function::New(env, WitchSearchStop));
    exports.Set("flowerFarmStart", Napi::Function::New(env, FlowerFarmStart));
    exports.Set("flowerFarmPoll", Napi::Function::New(env, FlowerFarmPoll));
    exports.Set("flowerFarmPause", Napi::Function::New(env, FlowerFarmPause));
    exports.Set("flowerFarmResume", Napi::Function::New(env, FlowerFarmResume));
    exports.Set("flowerFarmStop", Napi::Function::New(env, FlowerFarmStop));
    exports.Set("trialStart", Napi::Function::New(env, TrialStart));
    exports.Set("trialPoll", Napi::Function::New(env, TrialPoll));
    exports.Set("trialPause", Napi::Function::New(env, TrialPause));
    exports.Set("trialResume", Napi::Function::New(env, TrialResume));
    exports.Set("trialStop", Napi::Function::New(env, TrialStop));
    exports.Set("trialChambers", Napi::Function::New(env, TrialChambers));
    exports.Set("strongholdPortals", Napi::Function::New(env, StrongholdPortals));
    exports.Set("geodeStart", Napi::Function::New(env, GeodeStart));
    exports.Set("geodePoll", Napi::Function::New(env, GeodePoll));
    exports.Set("geodePause", Napi::Function::New(env, GeodePause));
    exports.Set("geodeResume", Napi::Function::New(env, GeodeResume));
    exports.Set("geodeStop", Napi::Function::New(env, GeodeStop));
    exports.Set("geodeChunk", Napi::Function::New(env, GeodeChunk));
    exports.Set("riverSearchStart", Napi::Function::New(env, RiverSearchStart));
    exports.Set("riverSearchPoll", Napi::Function::New(env, RiverSearchPoll));
    exports.Set("riverSearchPause", Napi::Function::New(env, RiverSearchPause));
    exports.Set("riverSearchResume", Napi::Function::New(env, RiverSearchResume));
    exports.Set("riverSearchStop", Napi::Function::New(env, RiverSearchStop));
    exports.Set("riverVersions", Napi::Function::New(env, RiverVersions));
    exports.Set("fortressSearchStart", Napi::Function::New(env, FortressSearchStart));
    exports.Set("fortressSearchPoll", Napi::Function::New(env, FortressSearchPoll));
    exports.Set("fortressSearchPause", Napi::Function::New(env, FortressSearchPause));
    exports.Set("fortressSearchResume", Napi::Function::New(env, FortressSearchResume));
    exports.Set("fortressSearchStop", Napi::Function::New(env, FortressSearchStop));
    exports.Set("multiMonumentSearchStart", Napi::Function::New(env, MultiMonumentSearchStart));
    exports.Set("multiMonumentSearchPoll", Napi::Function::New(env, MultiMonumentSearchPoll));
    exports.Set("multiMonumentSearchPause", Napi::Function::New(env, MultiMonumentSearchPause));
    exports.Set("multiMonumentSearchResume", Napi::Function::New(env, MultiMonumentSearchResume));
    exports.Set("multiMonumentSearchStop", Napi::Function::New(env, MultiMonumentSearchStop));
    exports.Set("doubleMonumentSearchStart", Napi::Function::New(env, DoubleMonumentSearchStart));
    exports.Set("doubleMonumentSearchPoll", Napi::Function::New(env, DoubleMonumentSearchPoll));
    exports.Set("doubleMonumentSearchPause", Napi::Function::New(env, DoubleMonumentSearchPause));
    exports.Set("doubleMonumentSearchResume", Napi::Function::New(env, DoubleMonumentSearchResume));
    exports.Set("doubleMonumentSearchStop", Napi::Function::New(env, DoubleMonumentSearchStop));
    exports.Set("noslimeStart", Napi::Function::New(env, NoSlimeStart));
    exports.Set("noslimePoll", Napi::Function::New(env, NoSlimePoll));
    exports.Set("noslimePause", Napi::Function::New(env, NoSlimePause));
    exports.Set("noslimeResume", Napi::Function::New(env, NoSlimeResume));
    exports.Set("noslimeStop", Napi::Function::New(env, NoSlimeStop));
    exports.Set("noslimeListBiomes", Napi::Function::New(env, NoSlimeListBiomes));
    exports.Set("dungeonStart", Napi::Function::New(env, DungeonStart));
    exports.Set("dungeonPoll", Napi::Function::New(env, DungeonPoll));
    exports.Set("dungeonPause", Napi::Function::New(env, DungeonPause));
    exports.Set("dungeonResume", Napi::Function::New(env, DungeonResume));
    exports.Set("dungeonStop", Napi::Function::New(env, DungeonStop));
    exports.Set("dungeonVersions", Napi::Function::New(env, DungeonVersions));
    return exports;
}

NODE_API_MODULE(allinone, Init)
