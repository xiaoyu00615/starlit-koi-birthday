import { describe, expect, it } from 'vitest';

import { pickBlessing } from './blessing-picker';
import { BLESSINGS, BLESSING_TEMPLATE_COUNT } from './blessings';
import { STAR_NODES, getStarNode } from './nodes';
import { STAR_NODE_IDS } from './node-ids';

describe('祝福模板注册表', () => {
  it('每颗星至少三套模板', () => {
    for (const id of STAR_NODE_IDS) {
      expect(BLESSINGS[id].length).toBeGreaterThanOrEqual(3);
    }
  });

  it('模板总数不少于 21 条', () => {
    expect(BLESSING_TEMPLATE_COUNT).toBeGreaterThanOrEqual(21);
  });

  it('模板 id 全局唯一，不会串到别的星上', () => {
    const ids = Object.values(BLESSINGS).flatMap((templates) => templates.map((item) => item.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('文案非空、字面不重复、不像系统通知', () => {
    const texts = Object.values(BLESSINGS).flatMap((templates) => templates.map((item) => item.text));
    expect(new Set(texts).size).toBe(texts.length);

    for (const text of texts) {
      expect(text.trim().length).toBeGreaterThan(8);
      // 不允许出现「点击」「立即」「恭喜」这类界面 / 营销语气。
      expect(text).not.toMatch(/点击|立即|恭喜|领取|限时|活动/);
      // 不用感叹号堆情绪。
      expect(text).not.toContain('！');
    }
  });

  it('每个节点的模板情绪基调互不相同，避免同一颗星读起来像复读', () => {
    for (const id of STAR_NODE_IDS) {
      const moods = BLESSINGS[id].map((item) => item.mood);
      expect(new Set(moods).size).toBeGreaterThanOrEqual(3);
    }
  });

  it('节点数据里的模板引用与注册表是同一份', () => {
    for (const node of STAR_NODES) {
      expect(node.blessingTemplates).toBe(BLESSINGS[node.id]);
    }
  });
});

describe('pickBlessing：确定性抽取', () => {
  it('同一个 (seed, node) 永远抽到同一条', () => {
    const node = getStarNode('departure');
    const first = pickBlessing(node, 20260421);
    const second = pickBlessing(node, 20260421);

    expect(second).toEqual(first);
    expect(first.templateId.length).toBeGreaterThan(0);
    expect(first.text.length).toBeGreaterThan(0);
  });

  it('同一颗星在不同种子下会抽到不同模板（至少两个取值）', () => {
    const node = getStarNode('encounter');
    const picked = new Set(
      Array.from({ length: 24 }, (_, index) => pickBlessing(node, index * 977).templateId),
    );
    expect(picked.size).toBeGreaterThan(1);
  });

  it('同一趟旅程里已用过的模板不再复用', () => {
    const node = getStarNode('fortune');
    const used: string[] = [];

    for (let round = 0; round < node.blessingTemplates.length; round += 1) {
      const pick = pickBlessing(node, 20260421, used);
      expect(used).not.toContain(pick.templateId);
      used.push(pick.templateId);
    }

    expect(used).toHaveLength(node.blessingTemplates.length);
    expect(new Set(used).size).toBe(used.length);
  });

  it('模板全部用完时不抛错，回退到第一条', () => {
    const node = getStarNode('wish');
    const allUsed = node.blessingTemplates.map((item) => item.id);
    const pick = pickBlessing(node, 1, allUsed);

    expect(pick.templateId).toBe(node.blessingTemplates[0]?.id);
  });

  it('七颗星各抽一次，模板互不重复', () => {
    const used: string[] = [];
    const picked: string[] = [];

    for (const id of STAR_NODE_IDS) {
      const pick = pickBlessing(getStarNode(id), 20260421, used);
      used.push(pick.templateId);
      picked.push(pick.text);
    }

    expect(new Set(used).size).toBe(7);
    expect(new Set(picked).size).toBe(7);
  });
});
