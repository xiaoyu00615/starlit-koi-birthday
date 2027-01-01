/**
 * G22 随机线路 + 行星组合的跨层类型（shared 层）：
 * engine 抽取后经 app/stage 写入 features 的旅程上下文，
 * features 不得直接依赖 engine，故类型放 shared。
 */

export type G22PlanetInfo = {
  nodeId: string;
  profileId: string;
  name: string;
  epithet: string;
  intro: string;
  type: string;
  typeLabel: string;
};

export type G22RouteInfo = {
  seed: number;
  family: string;
  familyLabel: string;
  fingerprint: string;
  params: Record<string, number>;
  /** 与最近历史线路的最小几何差异（u）。 */
  minHistoryDistance: number;
  seedAttempts: number;
  planetFingerprint: string;
  planets: G22PlanetInfo[];
};
