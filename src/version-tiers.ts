/** Shared version-tier helpers for searcher UI sync and result jumps. */

import type { McVersion } from './native';

export type VersionTuple = [number, number, number];

export function versionTuple(value: string): VersionTuple | null {
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(value);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
}

export function compareTuple(a: VersionTuple, b: VersionTuple): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function atLeast(current: VersionTuple, min: VersionTuple): boolean {
  return compareTuple(current, min) >= 0;
}

function atMost(current: VersionTuple, max: VersionTuple): boolean {
  return compareTuple(current, max) <= 0;
}

function inClosed(current: VersionTuple, min: VersionTuple, max: VersionTuple): boolean {
  return atLeast(current, min) && atMost(current, max);
}

/** Return representative map version if current is outside the tier; otherwise undefined (keep map). */
export function jumpIfOutside(current: string, inRange: (v: VersionTuple) => boolean, representative: string): string | undefined {
  const tuple = versionTuple(current);
  if (tuple && inRange(tuple)) return undefined;
  return representative;
}

/* ---- Low-Y cave / river: pre | sulfur ---- */

export type LowyUiVersion = 'pre' | 'sulfur';

export function lowyTierFromMap(mapName: string): LowyUiVersion {
  const v = versionTuple(mapName);
  if (!v) return 'sulfur';
  return atMost(v, [26, 1, 0]) ? 'pre' : 'sulfur';
}

export function lowyJumpMc(tier: LowyUiVersion, current: string): string | undefined {
  if (tier === 'pre') {
    return jumpIfOutside(current, (v) => atMost(v, [26, 1, 0]), '26.1');
  }
  return jumpIfOutside(current, (v) => atLeast(v, [26, 2, 0]), '26.4');
}

/** Resolve cubiomes mc id for cave/river sulfur|pre tiers (engine lookup, not display). */
export function resolveLowyMc(ui: LowyUiVersion, versions: McVersion[]): number {
  if (ui === 'sulfur') {
    const hit =
      versions.find((item) => item.name === '26.4') ||
      versions.find((item) => item.name === '26.3') ||
      versions.find((item) => item.name === '26.2') ||
      versions[versions.length - 1];
    return hit?.id ?? 0;
  }
  const hit =
    versions.find((item) => item.name === '26.1') ||
    versions.find((item) => item.name === '1.21.11') ||
    versions.find((item) => item.name.startsWith('1.21')) ||
    versions[0];
  return hit?.id ?? 0;
}

/* ---- Slime: 1.18 | middle | modern(26.2~26.3) | latest(26.4+) ---- */

export type SlimeLikeTier = '1.18' | 'middle' | 'modern' | 'latest';

export function slimeLikeTierFromMap(mapName: string): SlimeLikeTier {
  const v = versionTuple(mapName);
  if (!v) return 'latest';
  if (v[0] === 1 && v[1] === 18) return '1.18';
  if (atMost(v, [26, 1, 0])) return 'middle';
  if (atMost(v, [26, 3, 0])) return 'modern';
  return 'latest';
}

export function slimeLikeJumpMc(tier: SlimeLikeTier, current: string): string | undefined {
  if (tier === '1.18') {
    return jumpIfOutside(current, (v) => v[0] === 1 && v[1] === 18, '1.18');
  }
  if (tier === 'middle') {
    return jumpIfOutside(
      current,
      (v) => !(v[0] === 1 && v[1] === 18) && atMost(v, [26, 1, 0]),
      '26.1',
    );
  }
  if (tier === 'modern') {
    return jumpIfOutside(current, (v) => inClosed(v, [26, 2, 0], [26, 3, 0]), '26.3');
  }
  return jumpIfOutside(current, (v) => atLeast(v, [26, 4, 0]), '26.4');
}

/* ---- No-slime: one tier per overworld biome introduction ---- */

export type NoSlimeLikeTier = '1.18' | '1.19' | '1.20~1.21.3' | '1.21.4~26.1' | '26.2' | '26.3' | '26.4+';

export function noslimeTierFromMap(mapName: string): NoSlimeLikeTier {
  const v = versionTuple(mapName);
  if (!v) return '26.4+';
  if (v[0] === 1 && v[1] === 18) return '1.18';
  if (v[0] === 1 && v[1] === 19) return '1.19';
  if (atLeast(v, [1, 20, 0]) && atMost(v, [1, 21, 3])) return '1.20~1.21.3';
  if (atLeast(v, [1, 21, 4]) && atMost(v, [26, 1, 0])) return '1.21.4~26.1';
  if (v[0] === 26 && v[1] === 2) return '26.2';
  if (v[0] === 26 && v[1] === 3) return '26.3';
  if (atLeast(v, [26, 4, 0])) return '26.4+';
  return '26.4+';
}

export function noslimeJumpMc(tier: NoSlimeLikeTier, current: string): string | undefined {
  if (tier === '1.18') {
    return jumpIfOutside(current, (v) => v[0] === 1 && v[1] === 18, '1.18');
  }
  if (tier === '1.19') {
    return jumpIfOutside(current, (v) => v[0] === 1 && v[1] === 19, '1.19');
  }
  if (tier === '1.20~1.21.3') {
    return jumpIfOutside(current, (v) => atLeast(v, [1, 20, 0]) && atMost(v, [1, 21, 3]), '1.21.3');
  }
  if (tier === '1.21.4~26.1') {
    return jumpIfOutside(current, (v) => atLeast(v, [1, 21, 4]) && atMost(v, [26, 1, 0]), '26.1');
  }
  if (tier === '26.2') {
    return jumpIfOutside(current, (v) => v[0] === 26 && v[1] === 2, '26.2');
  }
  if (tier === '26.3') {
    return jumpIfOutside(current, (v) => v[0] === 26 && v[1] === 3, '26.3');
  }
  return jumpIfOutside(current, (v) => atLeast(v, [26, 4, 0]), '26.4');
}

/* ---- Witch: old 1.18 | middle | modern(26.2+) ---- */

export type WitchLikeTier = '1.18' | 'middle' | 'modern';

export function witchTierFromMap(mapName: string): WitchLikeTier {
  const v = versionTuple(mapName);
  if (!v) return 'modern';
  if (v[0] === 1 && v[1] === 18) return '1.18';
  if (atMost(v, [26, 1, 0])) return 'middle';
  return 'modern';
}

export function witchJumpMc(tier: WitchLikeTier, current: string): string | undefined {
  if (tier === '1.18') {
    return jumpIfOutside(current, (v) => v[0] === 1 && v[1] === 18, '1.18');
  }
  if (tier === 'middle') {
    return jumpIfOutside(
      current,
      (v) => !(v[0] === 1 && v[1] === 18) && atMost(v, [26, 1, 0]),
      '26.1',
    );
  }
  return jumpIfOutside(current, (v) => atLeast(v, [26, 2, 0]), '26.4');
}

export function witchGroupFromSlimeLike(tier: WitchLikeTier): 0 | 1 | 2 {
  if (tier === '1.18') return 0;
  if (tier === 'middle') return 1;
  return 2;
}

export function slimeLikeFromWitchGroup(group: 0 | 1 | 2): WitchLikeTier {
  if (group === 0) return '1.18';
  if (group === 1) return 'middle';
  return 'modern';
}

/* ---- Trial: legacy | modern | latest ---- */

export type TrialVersionTier = 'legacy' | 'modern' | 'latest';

export function trialTierFromMap(mapName: string): TrialVersionTier {
  const v = versionTuple(mapName);
  if (!v) return 'latest';
  if (inClosed(v, [1, 21, 0], [1, 21, 1])) return 'legacy';
  if (atLeast(v, [1, 21, 2]) && atMost(v, [26, 2, 0])) return 'modern';
  if (atLeast(v, [26, 3, 0])) return 'latest';
  // Below 1.21: no perfect match; leave latest as default for sync of unsupported maps.
  return 'latest';
}

export function trialJumpMc(tier: TrialVersionTier, current: string): string | undefined {
  if (tier === 'legacy') {
    return jumpIfOutside(current, (v) => inClosed(v, [1, 21, 0], [1, 21, 1]), '1.21.1');
  }
  if (tier === 'modern') {
    return jumpIfOutside(current, (v) => atLeast(v, [1, 21, 2]) && atMost(v, [26, 2, 0]), '26.2');
  }
  return jumpIfOutside(current, (v) => atLeast(v, [26, 3, 0]), '26.4');
}

/* ---- Flower: legacy | latest ---- */

export type FlowerVersionTier = 'legacy' | 'latest';

export function flowerTierFromMap(mapName: string): FlowerVersionTier {
  const v = versionTuple(mapName);
  if (!v) return 'latest';
  return atMost(v, [1, 21, 3]) ? 'legacy' : 'latest';
}

export function flowerJumpMc(tier: FlowerVersionTier, current: string): string | undefined {
  if (tier === 'legacy') {
    return jumpIfOutside(current, (v) => atMost(v, [1, 21, 3]), '1.21.3');
  }
  return jumpIfOutside(current, (v) => atLeast(v, [1, 21, 4]), '26.4');
}

/* ---- Geode: engine version keys ---- */

const GEODE_RANGES: { engine: string; min: VersionTuple; max: VersionTuple; map: string }[] = [
  { engine: '26.4', min: [26, 4, 0], max: [99, 0, 0], map: '26.4' },
  { engine: '26.3', min: [26, 3, 0], max: [26, 3, 0], map: '26.3' },
  { engine: '26.2', min: [1, 21, 9], max: [26, 2, 0], map: '26.2' },
  { engine: '1.21.6', min: [1, 21, 5], max: [1, 21, 8], map: '1.21.6' },
  { engine: '1.21.4', min: [1, 21, 2], max: [1, 21, 4], map: '1.21.4' },
  { engine: '1.21.1', min: [1, 21, 0], max: [1, 21, 1], map: '1.21.1' },
  { engine: '1.20.6', min: [1, 19, 4], max: [1, 20, 6], map: '1.20' },
  { engine: '1.19.2', min: [1, 19, 0], max: [1, 19, 3], map: '1.19.2' },
  { engine: '1.18.2', min: [1, 18, 2], max: [1, 18, 2], map: '1.18' },
  { engine: '1.18.1', min: [1, 18, 0], max: [1, 18, 1], map: '1.18' },
];

export function geodeEngineFromMap(mapName: string): string {
  const v = versionTuple(mapName);
  if (!v) return '26.4';
  for (const range of GEODE_RANGES) {
    if (inClosed(v, range.min, range.max)) return range.engine;
  }
  return '26.4';
}

export function geodeJumpMc(engine: string, current: string, mapTarget: string): string | undefined {
  const range = GEODE_RANGES.find((item) => item.engine === engine);
  if (!range) return mapTarget;
  return jumpIfOutside(current, (v) => inClosed(v, range.min, range.max), mapTarget);
}

/* ---- Dungeon: engine keys (same buckets as geode; top tier is 26.3+ covering 26.4) ---- */

const DUNGEON_RANGES: { engine: string; min: VersionTuple; max: VersionTuple; map: string }[] = [
  { engine: '26.3', min: [26, 3, 0], max: [99, 0, 0], map: '26.4' },
  { engine: '26.2', min: [1, 21, 9], max: [26, 2, 0], map: '26.2' },
  { engine: '1.21.6', min: [1, 21, 5], max: [1, 21, 8], map: '1.21.6' },
  { engine: '1.21.4', min: [1, 21, 2], max: [1, 21, 4], map: '1.21.4' },
  { engine: '1.21.1', min: [1, 21, 0], max: [1, 21, 1], map: '1.21.1' },
  { engine: '1.20.6', min: [1, 19, 4], max: [1, 20, 6], map: '1.20' },
  { engine: '1.19.2', min: [1, 19, 0], max: [1, 19, 3], map: '1.19.2' },
  { engine: '1.18.2', min: [1, 18, 2], max: [1, 18, 2], map: '1.18' },
  { engine: '1.18.1', min: [1, 18, 0], max: [1, 18, 1], map: '1.18' },
];

export function dungeonEngineFromMap(mapName: string): string {
  const v = versionTuple(mapName);
  if (!v) return '26.3';
  for (const range of DUNGEON_RANGES) {
    if (inClosed(v, range.min, range.max)) return range.engine;
  }
  return '26.3';
}

export function dungeonJumpMc(engine: string, current: string, mapTarget: string): string | undefined {
  const range = DUNGEON_RANGES.find((item) => item.engine === engine);
  if (!range) return mapTarget;
  return jumpIfOutside(current, (v) => inClosed(v, range.min, range.max), mapTarget);
}

/* ---- Monument / fortress: single 1.18+ tier — never change map version for 1.18+ ---- */

export function structureJumpMc(current: string): string | undefined {
  const v = versionTuple(current);
  if (v && (v[0] > 1 || (v[0] === 1 && v[1] >= 18))) return undefined;
  return '26.4';
}
