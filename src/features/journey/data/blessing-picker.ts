import { hashSeed } from '@/shared/utils/random';

import type { StarNode } from '../types';

export type BlessingPick = {
  templateId: string;
  text: string;
};

/**
 * 抽一条祝福。
 *
 * 确定性来自 (seed, node.id)：同一次会话同一个节点永远是同一句，
 * 刷新页面不会换词。usedTemplateIds 只用于避免七颗星之间撞同一句。
 */
export function pickBlessing(
  node: StarNode,
  seed: number,
  usedTemplateIds: readonly string[] = [],
): BlessingPick {
  const templates = node.blessingTemplates;

  if (templates.length === 0) {
    throw new Error(`节点 ${node.id} 没有任何祝福模板。`);
  }

  const used = new Set(usedTemplateIds);
  const offset = hashSeed(`${seed}:${node.id}`) % templates.length;

  for (let step = 0; step < templates.length; step += 1) {
    const candidate = templates[(offset + step) % templates.length];
    if (candidate && !used.has(candidate.id)) {
      return { templateId: candidate.id, text: candidate.text };
    }
  }

  // 理论上到不了这里：模板数 > 复用数。保留兜底而不是抛错。
  const fallback = templates[0];
  if (!fallback) {
    throw new Error(`节点 ${node.id} 的祝福模板为空。`);
  }
  return { templateId: fallback.id, text: fallback.text };
}
