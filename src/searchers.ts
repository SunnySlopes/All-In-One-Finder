export type SearcherId =
  | 'map'
  | 'LowYSwampHut'
  | 'River'
  | 'LowYDripstoneCave'
  | 'LowYPitDripstoneCave'
  | 'SlimeChunk'
  | 'NoSlimeChunk'
  | 'DoubleMonument'
  | 'MultiMonument'
  | 'NetherFortressCross'
  | 'NetherFortressOverall'
  | 'TrialSpawner'
  | 'BuddingAmethyst'
  | 'FlowerFarm'
  | 'Dungeon';

export interface SearcherItem {
  id: SearcherId;
  enabled: boolean;
  /**
   * Icon file under `public/icons` (name only, no extension). Items without an icon keep an
   * empty slot in the searcher bar so the layout stays stable.
   */
  icon?: string;
}

export const SEARCHER_ITEMS: SearcherItem[] = [
  // 地图不占 Tab：它由顶栏左侧的品牌图标承载（点击图标即回到地图）。
  { id: 'LowYSwampHut', enabled: true, icon: 'searcher_hut' },
  { id: 'River', enabled: true, icon: 'drowned' },
  { id: 'LowYDripstoneCave', enabled: true, icon: 'drowned' },
  { id: 'LowYPitDripstoneCave', enabled: true, icon: 'drowned' },
  { id: 'SlimeChunk', enabled: true, icon: 'slime_face' },
  { id: 'NoSlimeChunk', enabled: true, icon: 'noslime' },
  { id: 'DoubleMonument', enabled: true, icon: 'guardian' },
  { id: 'MultiMonument', enabled: true, icon: 'guardian' },
  { id: 'NetherFortressCross', enabled: true, icon: 'blaze' },
  { id: 'NetherFortressOverall', enabled: true, icon: 'blaze' },
  { id: 'TrialSpawner', enabled: true, icon: 'searcher_trial' },
  { id: 'BuddingAmethyst', enabled: true, icon: 'searcher_geode' },
  { id: 'FlowerFarm', enabled: true, icon: 'torchflower' },
  { id: 'Dungeon', enabled: true, icon: 'spawner' },
];

const DRIPSTONE_TABS: SearcherId[] = ['LowYDripstoneCave', 'LowYPitDripstoneCave'];

export function isDripstoneTab(id: SearcherId | null | undefined): boolean {
  return !!id && DRIPSTONE_TABS.includes(id);
}
