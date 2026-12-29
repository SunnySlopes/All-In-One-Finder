#include "map_service.h"
#include "stronghold_detail.h"
#include "terrain_map.h"
#include "trial_detail.h"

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
    exports.Set("trialChambers", Napi::Function::New(env, TrialChambers));
    exports.Set("strongholdPortals", Napi::Function::New(env, StrongholdPortals));
    return exports;
}

NODE_API_MODULE(allinone, Init)
