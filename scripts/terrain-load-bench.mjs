/**
 * Compare 1:1 terrain tile render cost for common map layers.
 *
 *   node scripts/terrain-load-bench.mjs [--label after] [--dll path] [--repeats 5]
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEngineClient } from './engine-client.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const enginePath = path.resolve(arg('--engine', path.join(root, 'native', 'build-engine', 'aio-engine.exe')));
const dllPath = path.resolve(arg('--dll', path.join(root, 'native', 'build-engine', 'allinone.dll')));
const label = arg('--label', 'run');
const seed = arg('--seed', '12345');
const mc = Number(arg('--mc', '30')); // MC_1_21_6
const sx = 128;
const sz = 128;
const tileCount = Math.max(1, Number(arg('--tiles', '8')));
const repeats = Math.max(1, Number(arg('--repeats', '5')));
const workers = Math.max(1, Number(arg('--workers', '6')));

function makeTiles(count) {
  const tiles = [];
  const side = Math.ceil(Math.sqrt(count));
  for (let z = 0; z < side && tiles.length < count; z++) {
    for (let x = 0; x < side && tiles.length < count; x++) {
      tiles.push({ scale: 1, x: x * sx, z: z * sz });
    }
  }
  return tiles;
}

async function timeCase(addon, scenario) {
  const tiles = makeTiles(tileCount);
  const payload = {
    mc,
    seed,
    dim: scenario.dim,
    largeBiomes: false,
    y: scenario.y,
    sx,
    sz,
    workers,
    layer: scenario.layer,
    tiles,
  };
  if (scenario.liquid !== undefined) payload.showLiquidSurface = scenario.liquid;

  await addon.renderTiles({
    ...payload,
    tiles: tiles.slice(0, Math.min(2, tiles.length)),
  });

  const samples = [];
  for (let i = 0; i < repeats; i++) {
    const t0 = performance.now();
    const buffer = await addon.renderTiles(payload);
    const ms = performance.now() - t0;
    const bytes = buffer?.byteLength ?? buffer?.length ?? 0;
    if (bytes < tiles.length * sx * sz * 4) {
      throw new Error(`short buffer for ${scenario.name}: ${bytes}`);
    }
    samples.push(ms);
  }
  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(samples.length / 2)];
  return { median, samples, tiles: tiles.length, perTile: median / tiles.length };
}

const scenarios = [
  { name: 'ow-surface', dim: 0, layer: 1, y: 319, liquid: false },
  { name: 'ow-surface-liquid', dim: 0, layer: 1, y: 319, liquid: true },
  { name: 'ow-caves-y63', dim: 0, layer: 2, y: 63, liquid: false },
  { name: 'ow-caves-y0', dim: 0, layer: 2, y: 0, liquid: false },
  { name: 'nether', dim: -1, layer: 1, y: 64, liquid: false },
  { name: 'nether-liquid', dim: -1, layer: 1, y: 64, liquid: true },
  { name: 'end', dim: 1, layer: 1, y: 128, liquid: false },
];

const client = await createEngineClient({ exe: enginePath, dll: dllPath, timeoutMs: 600000 });
try {
  console.log(`LABEL=${label}`);
  console.log(`dll=${dllPath}`);
  console.log(`mc=${mc} seed=${seed} tile=${sx}x${sz} tiles=${tileCount} workers=${workers} repeats=${repeats}`);
  for (const scenario of scenarios) {
    try {
      const result = await timeCase(client.proxy, scenario);
      console.log(
        `CASE\t${scenario.name}\tmedian_ms=${result.median.toFixed(1)}\tms_per_tile=${result.perTile.toFixed(1)}\tsamples=${result.samples.map((v) => v.toFixed(0)).join(',')}`,
      );
    } catch (error) {
      console.log(`CASE\t${scenario.name}\tERROR\t${error.message || error}`);
    }
  }
} finally {
  await client.close?.();
  process.exit(0);
}
