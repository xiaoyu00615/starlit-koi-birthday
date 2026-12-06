import type { BlessingTemplate, StarNodeId } from '../types';

/**
 * 祝福模板注册表。
 *
 * 写作规范：
 * - 说人话，不像系统通知，不像广告；
 * - 每颗星三条，情绪各不相同（安静 / 温和 / 明亮），避免同一节点读起来像复读；
 * - 不堆砌「永远」「最」这类大词，克制才有分量。
 */
export const BLESSINGS: Record<StarNodeId, BlessingTemplate[]> = {
  departure: [
    {
      id: 'departure-1',
      mood: 'quiet',
      text: '有些路不是为了抵达，是为了让你知道自己还能出发。',
    },
    {
      id: 'departure-2',
      mood: 'warm',
      text: '今天不用准备好一切，带上愿意走的那一步就够了。',
    },
    {
      id: 'departure-3',
      mood: 'bright',
      text: '所有旅程的第一天，都长得像普通的一天。',
    },
    {
      id: 'departure-4',
      mood: 'quiet',
      text: '你已经在路上了，剩下的交给沿途。',
    },
  ],
  encounter: [
    {
      id: 'encounter-1',
      mood: 'quiet',
      text: '你们本来会错过的，可那天两个人都多留了一会儿。',
    },
    {
      id: 'encounter-2',
      mood: 'warm',
      text: '有些人出现得毫无道理，却刚好补上了那块缺口。',
    },
    {
      id: 'encounter-3',
      mood: 'bright',
      text: '相遇从来不需要理由，只需要有人先开口。',
    },
    {
      id: 'encounter-4',
      mood: 'warm',
      text: '后来你才明白，那天的巧合是被认真对待过的。',
    },
  ],
  fortune: [
    {
      id: 'fortune-1',
      mood: 'warm',
      text: '愿你在最不抱期待的那天，收到一个刚刚好的消息。',
    },
    {
      id: 'fortune-2',
      mood: 'quiet',
      text: '好运不总是大声的，有时它只是一杯刚好温的水。',
    },
    {
      id: 'fortune-3',
      mood: 'bright',
      text: '你值得的那些正在来的路上，只是路上有点堵。',
    },
    {
      id: 'fortune-4',
      mood: 'warm',
      text: '愿你随手做的事，长出你没想过的果实。',
    },
  ],
  courage: [
    {
      id: 'courage-1',
      mood: 'quiet',
      text: '勇敢不是不害怕，是手还在抖，脚还是往前迈了。',
    },
    {
      id: 'courage-2',
      mood: 'warm',
      text: '你不需要变得更强，你只需要允许自己再试一次。',
    },
    {
      id: 'courage-3',
      mood: 'bright',
      text: '那些你以为过不去的，后来都成了你说话的底气。',
    },
    {
      id: 'courage-4',
      mood: 'quiet',
      text: '成长常常是安静的，只有你自己知道那天有多难。',
    },
  ],
  guardian: [
    {
      id: 'guardian-1',
      mood: 'warm',
      text: '有人在你不知道的地方，一直替你留着灯。',
    },
    {
      id: 'guardian-2',
      mood: 'quiet',
      text: '愿你有可以随时回去的地方，也有一句不用解释就懂的人。',
    },
    {
      id: 'guardian-3',
      mood: 'bright',
      text: '守护不是替你挡住所有风雨，是下雨时有人和你一起淋。',
    },
    {
      id: 'guardian-4',
      mood: 'quiet',
      text: '你不是一个人扛着的，只是你太习惯不说了。',
    },
  ],
  wish: [
    {
      id: 'wish-1',
      mood: 'quiet',
      text: '愿望说出来会变轻，但不说出来也不会消失。',
    },
    {
      id: 'wish-2',
      mood: 'warm',
      text: '愿你想要的未来，正被今天的小事一点点搭起来。',
    },
    {
      id: 'wish-3',
      mood: 'bright',
      text: '不用急着实现，先允许自己认真地想要。',
    },
    {
      id: 'wish-4',
      mood: 'quiet',
      text: '有些愿望实现得很慢，是因为它想陪你久一点。',
    },
  ],
  eternity: [
    {
      id: 'eternity-1',
      mood: 'quiet',
      text: '记忆不会真的消失，它只是换了一种方式留在你身上。',
    },
    {
      id: 'eternity-2',
      mood: 'warm',
      text: '你珍视的那些时刻，也在悄悄地珍视你。',
    },
    {
      id: 'eternity-3',
      mood: 'bright',
      text: '永恒不是不变，是过了很久，你依然愿意想起。',
    },
    {
      id: 'eternity-4',
      mood: 'warm',
      text: '愿你留下的每一段光，都有人替你记得。',
    },
  ],
};

/** 模板总量，供测试与文档引用（不写死数字）。 */
export const BLESSING_TEMPLATE_COUNT = Object.values(BLESSINGS).reduce(
  (total, templates) => total + templates.length,
  0,
);
