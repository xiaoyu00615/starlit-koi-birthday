import { createSeededRandom } from '../starfield/generateStars';
import { PLANET_CATALOG } from './planetCatalog';
import type { PlanetAssignment, PlanetProfile } from './planetTypes';

/**
 * 行星抽取（G22）：每次从 18 个档案中抽 7 个不重复，
 * 且组合指纹与最近历史不同（与线路历史一起避开，
 * 见 randomRoute.ts 的 RouteHistoryEntry.planetFingerprint）。
 */

/** 组合指纹：抽中档案 id 按节点顺序拼接。 */
export function planetComboFingerprint(profiles: readonly PlanetProfile[]): string {
  return profiles.map((p) => p.id).join('+');
}

/**
 * 按种子抽 7 个不重复档案（Fisher–Yates 洗牌取前 7，
 * 同种子同组合）。avoidFingerprints 含上次组合时换种子流
 * 重抽，直到组合不同（上限内必达：18 选 7 有 31824 种有序组合）。
 */
export function drawPlanets(
  seed: number,
  count: number,
  avoidFingerprints: readonly string[] = [],
): PlanetProfile[] {
  const avoid = new Set(avoidFingerprints);
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const random = createSeededRandom((seed + attempt * 0x9e3779b9) >>> 0);
    const pool = [...PLANET_CATALOG];
    for (let i = pool.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [pool[i], pool[j]] = [pool[j]!, pool[i]!];
    }
    const drawn = pool.slice(0, count);
    if (!avoid.has(planetComboFingerprint(drawn))) return drawn;
  }
  // 理论不可达：返回最后一次抽取，不假装避开。
  return [...PLANET_CATALOG].slice(0, count);
}

/** 抽取并按节点顺序分配（01→07）。 */
export function assignPlanets(
  seed: number,
  nodeIds: readonly string[],
  avoidFingerprints: readonly string[] = [],
): { assignment: PlanetAssignment; profiles: PlanetProfile[]; fingerprint: string } {
  const profiles = drawPlanets(seed, nodeIds.length, avoidFingerprints);
  const assignment = new Map(nodeIds.map((id, i) => [id, profiles[i]!]));
  return { assignment, profiles, fingerprint: planetComboFingerprint(profiles) };
}
