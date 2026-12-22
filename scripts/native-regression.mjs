import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const enginePath = path.resolve(arg('--engine', path.join(root, 'native', 'build-engine', 'aio-engine.exe')));
const dllPath = path.resolve(arg('--dll', path.join(root, 'native', 'build-engine', 'allinone.dll')));
const outPath = path.resolve(arg('--out', path.join(root, 'test-results', 'native-regression-result.json')));
const timeoutMs = Number(arg('--timeout', '180000'));

const { createEngineClient } = await import('./engine-client.mjs');
const engineClient = await createEngineClient({ exe: enginePath, dll: dllPath, timeoutMs });
const addon = engineClient.proxy;

function canon(value) {
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map(canon);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = canon(value[key]);
    return out;
  }
  return value;
}

const versions = await addon.versions();
const features = await addon.features();
const mc = (versions.find((item) => item.name === '26.3') || versions[versions.length - 1]).id;
const hash = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');
const featureId = (key) => {
  const item = features.find((entry) => entry.key === key);
  if (!item) throw new Error(`missing feature ${key}`);
  return item.id;
};

const cases = {};
const overworldTypes = features.filter((item) => item.dim === 0).map((item) => item.id);
const structuresOverworld = await addon.structures({
  mc,
  seed: '123',
  dim: 0,
  largeBiomes: false,
  x0: -1024,
  z0: -1024,
  x1: 1024,
  z1: 1024,
  types: overworldTypes,
});
const structuresNether = await addon.structures({
  mc,
  seed: '123',
  dim: -1,
  largeBiomes: false,
  x0: -2048,
  z0: -2048,
  x1: 2048,
  z1: 2048,
  types: features.filter((item) => item.dim === -1).map((item) => item.id),
});

cases.basic = {
  versions: canon(versions),
  features: canon(features),
  biome: canon(await addon.biomeAt({ mc, seed: '123', dim: 0, largeBiomes: false, x: 0, y: 64, z: 0 })),
  overlay: canon(await addon.overlayCapability({ mc })),
  structuresOverworld: canon(structuresOverworld),
  structuresEnd: canon(
    await addon.structures({
      mc,
      seed: '123',
      dim: 1,
      largeBiomes: false,
      x0: -1200,
      z0: -1200,
      x1: 1200,
      z1: 1200,
      types: features.filter((item) => item.dim === 1).map((item) => item.id),
    }),
  ),
  structuresNether: canon(structuresNether),
  slimeMask: hash(await addon.slimeMask({ seed: '123', cx: -8, cz: -8, w: 16, h: 16 })),
  strongholdPortals: canon(
    await addon.strongholdPortals({
      mc,
      seed: '123',
      portals: [
        { x: -476, z: -2620 },
        { x: 1988, z: 788 },
        { x: -1852, z: 1636 },
      ],
    }),
  ),
  tile16: hash(
    await addon.renderTile({
      mc,
      seed: '123',
      dim: 0,
      largeBiomes: false,
      scale: 16,
      x: -256,
      z: -256,
      sx: 32,
      sz: 32,
      y: 64,
    }),
  ),
  tile1: hash(
    await addon.renderTile({
      mc,
      seed: '123',
      dim: 0,
      largeBiomes: false,
      scale: 1,
      x: -64,
      z: -64,
      sx: 64,
      sz: 64,
      y: 64,
    }),
  ),
};

const SX = 128;
const SZ = 128;
const CAVE_CELLS = (SX / 4) * (SZ / 4);
const RGBA_STRIDE = SX * SZ * 4;
const HEIGHT_STRIDE = SX * SZ * 2;
const LIQUID_Y_STRIDE = SX * SZ * 2;
const LIQUID_KIND_STRIDE = SX * SZ;

function caveClasses(buffer) {
  const start = RGBA_STRIDE + HEIGHT_STRIDE + LIQUID_Y_STRIDE + LIQUID_KIND_STRIDE;
  const counts = { none: 0, dry: 0, water: 0, lava: 0 };
  for (let i = 0; i < CAVE_CELLS; i++) {
    const value = buffer[start + i];
    if (value === 1) counts.dry++;
    else if (value === 2) counts.water++;
    else if (value === 3) counts.lava++;
    else counts.none++;
  }
  return counts;
}

async function terrainCase(args, withCaves = false) {
  const buffer = await addon.renderTiles({ sx: SX, sz: SZ, dim: 0, largeBiomes: false, y: 64, ...args });
  const out = { len: buffer.length, hash: hash(buffer) };
  if (withCaves) out.caves = caveClasses(buffer);
  return out;
}

cases.terrain = {
  layer1: await terrainCase({ mc, seed: '123', layer: 1, tiles: [{ scale: 1, x: -64, z: -64 }] }),
  layer2Same: await terrainCase(
    {
      mc,
      seed: '123',
      layer: 2,
      tiles: [{ scale: 1, x: -64, z: -64 }],
    },
    true,
  ),
  layer2: await terrainCase(
    {
      mc,
      seed: '2024930312894089656',
      layer: 2,
      tiles: [{ scale: 1, x: -256, z: -256 }],
    },
    true,
  ),
  layer2Caves118: await terrainCase(
    {
      mc: versions.find((item) => item.name === '1.18.2').id,
      seed: '-1051743253566878335',
      layer: 2,
      tiles: [{ scale: 1, x: 0, z: 0 }],
    },
    true,
  ),
  layer1NoCaves: await terrainCase({
    mc: versions.find((item) => item.name === '1.18.2').id,
    seed: '-1051743253566878335',
    layer: 1,
    tiles: [{ scale: 1, x: 0, z: 0 }],
  }),
  lavaSea: await terrainCase({
    mc,
    seed: '5004272888356068531',
    layer: 1,
    tiles: [{ scale: 1, x: 2355072, z: -8778880 }],
  }),
  lavaSeaCaves: await terrainCase(
    {
      mc,
      seed: '5004272888356068531',
      layer: 2,
      tiles: [{ scale: 1, x: 2355072, z: -8778880 }],
    },
    true,
  ),
  layer1Nether: await terrainCase({
    mc,
    seed: '123',
    layer: 1,
    dim: -1,
    tiles: [{ scale: 1, x: -64, z: -64 }],
  }),
  layer1Scale4: await terrainCase({ mc, seed: '123', layer: 1, tiles: [{ scale: 4, x: -16, z: -16 }] }),
  layer2Scale4: await terrainCase({ mc, seed: '123', layer: 2, tiles: [{ scale: 4, x: -16, z: -16 }] }),
  layer2SliceY0: await terrainCase(
    {
      mc,
      seed: '123',
      layer: 2,
      y: 0,
      tiles: [{ scale: 1, x: -64, z: -64 }],
    },
    true,
  ),
};

const lootKeys = new Set(['desert_pyramid', 'jungle_temple', 'outpost', 'mansion', 'ancient_city', 'trail_ruins']);
const lootTargets = structuresOverworld
  .filter((item) => lootKeys.has(features.find((feature) => feature.id === item.type)?.key ?? ''))
  .slice(0, 8)
  .map((item) => ({ x: item.x, z: item.z, type: item.type }));
const monuments = structuresOverworld
  .filter((item) => item.type === featureId('monument'))
  .slice(0, 4)
  .map((item) => ({ x: item.x, z: item.z }));
const trials = structuresOverworld
  .filter((item) => item.type === featureId('trial_chambers'))
  .slice(0, 4)
  .map((item) => ({ x: item.x, z: item.z }));
const fortress = structuresNether.find((item) => item.type === featureId('fortress'));

cases.overlays = {
  lootChests: canon(
    await addon.lootChests({
      mc,
      seed: '123',
      structures: lootTargets,
    }),
  ),
  monumentSponge: canon(
    await addon.monumentSponge({
      mc,
      seed: '123',
      monuments,
    }),
  ),
  trialChambers: canon(
    await addon.trialChambers({
      mc,
      seed: '123',
      chambers: trials,
    }),
  ),
  fortressBounds: fortress
    ? canon(
        await addon.structureBounds({
          mc,
          seed: '123',
          type: fortress.type,
          x: fortress.x,
          z: fortress.z,
        }),
      )
    : null,
  biomeColors: canon(await addon.listBiomeColors({ dim: 0 })),
};

const payload = {
  backend: 'engine',
  addon: enginePath,
  addonBytes: fs.statSync(enginePath).size,
  addonSha256: crypto.createHash('sha256').update(fs.readFileSync(enginePath)).digest('hex'),
  cases,
};
await engineClient.close();
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(payload, null, 2));
console.log(
  JSON.stringify(
    {
      backend: payload.backend,
      addon: payload.addon,
      addonBytes: payload.addonBytes,
      out: outPath,
      cases: Object.fromEntries(
        Object.entries(cases).map(([key, value]) => [
          key,
          value && value.layer1 ? 'terrain layers' : value && value.lootChests ? 'overlays' : 'basic',
        ]),
      ),
    },
    null,
    2,
  ),
);

const failed = Object.values(cases).some((value) => value == null);
process.exit(failed ? 1 : 0);
