import type { G22RouteInfo } from '../../../shared/types/g22';
import type { CameraTuning } from '../../camera/CameraConfig';

export type { G22PlanetInfo, G22RouteInfo } from '../../../shared/types/g22';
import {
  chooseRandomRoute,
  loadRouteHistory,
  saveRouteHistory,
  type RouteHistoryEntry,
} from '../../camera-core/pattern/randomRoute';
import type { StarPattern } from '../../camera-core/pattern/types';
import { assignPlanets } from '../../planets/planetSelection';
import {
  PLANET_TYPE_LABELS,
  type PlanetAssignment,
} from '../../planets/planetTypes';

/**
 * G22 会话（随机线路 + 行星组合）：每次打开/重开/换一条调用
 * regenerate，抽与最近 5 条不同的线路，并从 18 个行星档案抽
 * 7 个不重复、组合与最近历史不同；结果写回 localStorage 历史。
 * 舞台只负责把 pattern/assignment 应用到场景。
 */

export type G22Draw = {
  pattern: StarPattern;
  assignment: PlanetAssignment;
  info: G22RouteInfo;
};

export class G22Session {
  private history: RouteHistoryEntry[] = loadRouteHistory();
  private currentInfo: G22RouteInfo | null = null;

  get info(): G22RouteInfo | null {
    return this.currentInfo;
  }

  /** 抽一条新线路 + 新行星组合（保证与最近历史不同）。 */
  regenerate(orderedIds: readonly string[], tuning: CameraTuning): G22Draw {
    const chosen = chooseRandomRoute({
      orderedIds,
      tuning,
      history: this.history,
    });
    const avoidPlanets = this.history
      .map((entry) => entry.planetFingerprint)
      .filter((value): value is string => Boolean(value));
    const { assignment, profiles, fingerprint } = assignPlanets(
      (chosen.entry.seed ^ 0x51ab3c9d) >>> 0,
      orderedIds,
      avoidPlanets,
    );
    const entry: RouteHistoryEntry = {
      ...chosen.entry,
      planetFingerprint: fingerprint,
    };
    this.history = saveRouteHistory(entry);
    const route = chosen.pattern.route!;
    const info: G22RouteInfo = {
      seed: chosen.entry.seed,
      family: route.family,
      familyLabel: route.familyLabel,
      fingerprint: route.fingerprint,
      params: route.params,
      minHistoryDistance: chosen.minHistoryDistance,
      seedAttempts: chosen.seedAttempts,
      planetFingerprint: fingerprint,
      planets: profiles.map((profile, index) => ({
        nodeId: orderedIds[index]!,
        profileId: profile.id,
        name: profile.name,
        epithet: profile.epithet,
        intro: profile.intro,
        type: profile.type,
        typeLabel: PLANET_TYPE_LABELS[profile.type],
      })),
    };
    this.currentInfo = info;
    return { pattern: chosen.pattern, assignment, info };
  }
}
