#pragma once

#include <cstdint>
#include <vector>

#include "map_service.h"

/*
 * Map layers beyond the classic biome colouring.
 *
 *   MAP_LAYER_BIOME            existing `renderTiles` path (unchanged)
 *   MAP_LAYER_TERRAIN          1:1 relief from the cave-free cubiomes
 *                              `sloped_cheese` density, biome colours underneath
 *   MAP_LAYER_TERRAIN_CAVES    1:1 cave layer by sampleY band:
 *                              y>=256 cubiomes surface; 64<=y<256 hybrid
 *                              (surface first, loots on high columns); y<64
 *                              full loots underground slice.
 *
 * Only 1:1 renders terrain; 1:4 and coarser always stay on the biome map. The
 * layer travels with the tile key on the front end, so terrain tiles and biome
 * tiles never overwrite each other.
 */
enum MapLayer {
    MAP_LAYER_BIOME = 0,
    MAP_LAYER_TERRAIN = 1,
    MAP_LAYER_TERRAIN_CAVES = 2,
};

/**
 * Render terrain tiles. `layer` must be MAP_LAYER_TERRAIN or
 * MAP_LAYER_TERRAIN_CAVES; `layer == MAP_LAYER_BIOME` is handled by
 * `renderTiles` in map_service.cpp and must not reach this function.
 *
 * Overworld MC 1.18+ uses the density / loots cave layers. Nether and End
 * use cubiomes density columns on layer 1 (biome+shade vs two-tone). Other
 * combinations fall back to plain biome colours with the terrain payload
 * zero-filled so the wire layout stays identical.
 */
void renderTerrainTiles(int mc, uint64_t seed, int dim, uint32_t flags, int blockY,
                        int layer, bool showLiquidSurface, bool surfaceBiomes,
                        const std::vector<TileSpec> &tiles, std::vector<TileImage> &out);

/**
 * Display solid top for one overworld column, matching the 1:1 cave terrain
 * tile at `sampleY`: y>=256 full cubiomes cave surface; 64<=y<256 hybrid
 * (loots slice where the real surface sits above the cut); y<64 loots
 * underground solid floor. Returns -64 when no solid is found.
 */
int overworldDisplaySolidTop(int mc, uint64_t seed, uint32_t flags, int x, int z, int sampleY);
