import type { PlanetProfile } from './planetTypes';

/**
 * 预设行星档案池（G22，用户 2027-01-01：「行星介绍，如启程星、
 * 幸运星这种的至少得预设十五个左右」）。
 *
 * 共 18 个档案，每次打开从池中随机抽 7 个不重复、与上次组合
 * 不同（见 planetSelection.ts）。每颗有自己的名字、性格与介绍，
 * 不是模板换色；视觉类型覆盖气态条纹/冰/熔岩/海洋/沙漠/紫晶/
 * 带环/翡翠八类，纹理由 planetTexture.ts 程序化生成，
 * 不使用任何外部图片。
 */
export const PLANET_CATALOG: readonly PlanetProfile[] = [
  {
    id: 'departure', name: '启程星', epithet: '愿意动身的那一颗',
    intro: '一切从这里亮起来。它不承诺终点，也不催促你，只是在你犹豫的夜里先替你迈出第一步——只要肯出发，星图就会自己展开。',
    type: 'ocean', palette: ['#2e6fb7', '#9fd8ef', '#123a63'], atmosphere: '#7fc4ea',
    radiusScale: 1.0, ring: false, ringTiltDeg: 0, ringColor: '#cfe8f5',
    features: { bandCount: 0, noiseScale: 3.2, spot: 0.4 }, seedOffset: 11,
  },
  {
    id: 'fortune', name: '幸运星', epithet: '让「刚好」有机会发生',
    intro: '它不制造奇迹，只是悄悄把概率往你这边推了一点点。那些刚好赶上的车、刚好亮起的灯、刚好说出口的话，都有它在背后眨眼睛。',
    type: 'gas-giant', palette: ['#d9a45b', '#f6ddae', '#8a5a28'], atmosphere: '#f0c98a',
    radiusScale: 1.22, ring: false, ringTiltDeg: 0, ringColor: '#f6ddae',
    features: { bandCount: 9, noiseScale: 2.4, spot: 0.9 }, seedOffset: 23,
  },
  {
    id: 'encounter', name: '相遇星', epithet: '平行轨迹的交点',
    intro: '两条本来互不相干的轨迹，因为一次小小的偏转有了交点。它相信所有相遇都不是偶然，只是宇宙提前排练了很久。',
    type: 'emerald', palette: ['#1f7a5c', '#8fe3c0', '#0c3d2e'], atmosphere: '#6fd3a7',
    radiusScale: 0.95, ring: false, ringTiltDeg: 0, ringColor: '#b8f0d4',
    features: { bandCount: 0, noiseScale: 3.8, spot: 0.3 }, seedOffset: 37,
  },
  {
    id: 'courage', name: '勇气星', epithet: '记得每一次「再试一次」',
    intro: '光最白、脾气最直的一颗。它记得你所有没说出口的「再试一次」，也记得你抖着手仍然伸出去的那一次——它把那些都算作勋章。',
    type: 'lava', palette: ['#3a2320', '#ff8a3c', '#160b09'], atmosphere: '#ff9a55',
    radiusScale: 0.92, ring: false, ringTiltDeg: 0, ringColor: '#ffb37a',
    features: { bandCount: 0, noiseScale: 4.6, spot: 0.7 }, seedOffset: 41,
  },
  {
    id: 'guardian', name: '守护星', epithet: '夜里替你留着的那盏灯',
    intro: '偏冷的蓝调，安静得像一句没说完的晚安。无论你走多远，它都在原地亮着，不问你去了哪里，只确认你还找得到回家的方向。',
    type: 'ice', palette: ['#a8cdea', '#eef7ff', '#4a7396'], atmosphere: '#bfe0f7',
    radiusScale: 1.05, ring: false, ringTiltDeg: 0, ringColor: '#e3f2fd',
    features: { bandCount: 0, noiseScale: 3.0, spot: 0.25 }, seedOffset: 53,
  },
  {
    id: 'wish', name: '愿望星', epithet: '要稍微抬头才看得见',
    intro: '位置最高的一颗，愿望总是要稍微抬头才看得见。它不保证实现，只保证你许愿的那一刻，心里是亮的——那本身就是一种实现。',
    type: 'amethyst', palette: ['#6b4fa1', '#c9a7eb', '#2e1d4d'], atmosphere: '#b18fe0',
    radiusScale: 0.98, ring: true, ringTiltDeg: 18, ringColor: '#d9c2f2',
    features: { bandCount: 0, noiseScale: 4.2, spot: 0.5 }, seedOffset: 67,
  },
  {
    id: 'eternity', name: '永恒星', epithet: '靠被想起而发亮',
    intro: '旅程的最后一颗，也是最安静的一颗。它不靠自己发光，靠被想起而发亮——只要还有人记得这段路，它就永远在星图上。',
    type: 'ringed', palette: ['#c8b18a', '#f2e3c2', '#77613c'], atmosphere: '#e8d5ae',
    radiusScale: 1.12, ring: true, ringTiltDeg: 24, ringColor: '#f2e3c2',
    features: { bandCount: 6, noiseScale: 2.2, spot: 0.2 }, seedOffset: 71,
  },
  {
    id: 'tide', name: '潮汐星', epithet: '涨落之间自有节拍',
    intro: '整颗星球被一片缓慢呼吸的海覆盖，潮起时它把秘密推向岸边，潮落时又把心事收回深处。它教你：退后不等于失去，只是为了下一次涨满。',
    type: 'ocean', palette: ['#1b7f8e', '#a5ecdf', '#0a3d47'], atmosphere: '#7fd8cf',
    radiusScale: 1.08, ring: false, ringTiltDeg: 0, ringColor: '#c2f2ea',
    features: { bandCount: 0, noiseScale: 2.8, spot: 0.35 }, seedOffset: 83,
  },
  {
    id: 'frost', name: '霜雪星', epithet: '把冬天过成节日的星',
    intro: '表面结着永不融化的霜花，每一片都长得不一样。它说寒冷不是惩罚，是让光变得更清澈的方式——越冷的夜，星星看得越远。',
    type: 'ice', palette: ['#cfe4f5', '#ffffff', '#6f93b3'], atmosphere: '#dcefff',
    radiusScale: 0.88, ring: false, ringTiltDeg: 0, ringColor: '#ffffff',
    features: { bandCount: 0, noiseScale: 5.0, spot: 0.15 }, seedOffset: 97,
  },
  {
    id: 'ember', name: '熔火星', epithet: '伤口里流着光',
    intro: '它的地表布满发光的裂纹，像被生活敲碎过又重新拼好。它不掩饰伤口，反而让光从裂缝里流出来——碎过的地方，往往最亮。',
    type: 'lava', palette: ['#2b1a16', '#ff6b35', '#0f0705'], atmosphere: '#ff8552',
    radiusScale: 1.02, ring: false, ringTiltDeg: 0, ringColor: '#ffa07a',
    features: { bandCount: 0, noiseScale: 5.4, spot: 0.8 }, seedOffset: 103,
  },
  {
    id: 'amethyst', name: '紫晶星', epithet: '梦境的矿脉',
    intro: '整颗星球像一块缓缓转动的紫水晶，内部封存着许多人没做完的梦。靠近它的时候，耳边会响起很轻的、像风铃一样的回声。',
    type: 'amethyst', palette: ['#7a4fb0', '#e0b8ff', '#381d5e'], atmosphere: '#c99df0',
    radiusScale: 0.94, ring: false, ringTiltDeg: 0, ringColor: '#e6ccff',
    features: { bandCount: 0, noiseScale: 4.8, spot: 0.6 }, seedOffset: 109,
  },
  {
    id: 'dune', name: '沙海星', epithet: '风写了又擦的情书',
    intro: '金色的沙丘一浪接一浪，风每天在上面写字，又每天擦掉重写。它不怕被遗忘，因为它相信：真正重要的事，风会替你一遍遍重写。',
    type: 'desert', palette: ['#c98f4e', '#f0d09a', '#7a4e22'], atmosphere: '#eac07f',
    radiusScale: 1.0, ring: false, ringTiltDeg: 0, ringColor: '#f0d09a',
    features: { bandCount: 5, noiseScale: 3.4, spot: 0.2 }, seedOffset: 127,
  },
  {
    id: 'jade', name: '翡翠星', epithet: '雨后第一片新叶',
    intro: '通体是雨后新叶的绿，云层里带着淡淡的金。它是那种看一眼就让人想深呼吸的星——提醒你，世界一直在悄悄变好，哪怕很慢。',
    type: 'emerald', palette: ['#2e8b57', '#a8e6b0', '#14402a'], atmosphere: '#8fd8a0',
    radiusScale: 1.06, ring: false, ringTiltDeg: 0, ringColor: '#c8f2cc',
    features: { bandCount: 0, noiseScale: 3.6, spot: 0.3 }, seedOffset: 131,
  },
  {
    id: 'rose', name: '玫瑰星', epithet: '把心动藏在条纹里',
    intro: '粉色的云带一圈圈缠绕，像一句没说出口的喜欢。它表面有颗小小的心形风暴，转了很多年还没散——有些心动，就是这么固执。',
    type: 'gas-giant', palette: ['#c96f8a', '#f7c8d4', '#7a3a50'], atmosphere: '#f0a8bc',
    radiusScale: 1.18, ring: false, ringTiltDeg: 0, ringColor: '#f7c8d4',
    features: { bandCount: 8, noiseScale: 2.6, spot: 1.0 }, seedOffset: 139,
  },
  {
    id: 'aurora', name: '极光星', epithet: '夜空在它头顶跳舞',
    intro: '它的两极终年垂着绿色的光幕，像夜空在它头顶轻轻跳舞。据说在极光星下许的愿，会被光带走，送到该收到的人梦里。',
    type: 'ice', palette: ['#3a6ea5', '#a8f0d8', '#16324f'], atmosphere: '#8fe8c8',
    radiusScale: 1.1, ring: true, ringTiltDeg: 12, ringColor: '#b8f5dd',
    features: { bandCount: 4, noiseScale: 3.0, spot: 0.3 }, seedOffset: 149,
  },
  {
    id: 'amber', name: '琥珀星', epithet: '把时间封存起来的星',
    intro: '它像一滴凝固的树脂，内部封存着远古的光。靠近它，时间会变慢一点点——刚好够你把某个瞬间，再认真看一遍。',
    type: 'desert', palette: ['#b5772e', '#f5c86e', '#5e3a12'], atmosphere: '#eebd72',
    radiusScale: 0.9, ring: false, ringTiltDeg: 0, ringColor: '#f5c86e',
    features: { bandCount: 3, noiseScale: 4.0, spot: 0.45 }, seedOffset: 157,
  },
  {
    id: 'deepblue', name: '深蓝星', epithet: '安静到能听见心跳',
    intro: '深邃的蓝，没有陆地，只有无边无际的静。它适合把说不出口的话说给它听——它不会回答，但会把每一句都收好，沉到最深处保管。',
    type: 'ocean', palette: ['#1d4e89', '#7fb2e5', '#0a2444'], atmosphere: '#6fa3dc',
    radiusScale: 1.15, ring: false, ringTiltDeg: 0, ringColor: '#a8c8ee',
    features: { bandCount: 0, noiseScale: 2.4, spot: 0.25 }, seedOffset: 163,
  },
  {
    id: 'dawn', name: '晨曦星', epithet: '永远在天亮前一分钟',
    intro: '它停在天亮前一分钟的时刻，东方泛着鱼肚白。它相信再长的夜也有尽头，而它存在的意义，就是陪你等到光来的那一秒。',
    type: 'ringed', palette: ['#d9a05b', '#ffe3b3', '#8a5a30'], atmosphere: '#ffd9a0',
    radiusScale: 1.04, ring: true, ringTiltDeg: 28, ringColor: '#ffe3b3',
    features: { bandCount: 7, noiseScale: 2.0, spot: 0.35 }, seedOffset: 173,
  },
];
