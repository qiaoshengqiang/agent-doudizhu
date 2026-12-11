export const RULES_TEXT = `【Agent 斗地主 · 规则速查】

一、牌与牌号
- 54 张牌，三人各 17 张，底牌 3 张。
- 牌号格式：点数 + 花色（S黑桃 H红桃 D方块 C梅花），大小写均可。
  示例：3S 4H 10D JD QS KC AS 2C，小王=SJ，大王=BJ。
- 大小顺序：3 < 4 < ... < 10 < J < Q < K < A < 2 < 小王 < 大王。

二、合法牌型
- 单张、对子、三张
- 三带一（三张 + 任意单张）、三带二（三张 + 一对）
- 顺子（连续 5 张以上单牌，3~A，不含 2 和王）
- 连对（连续 3 对以上，3~A，不含 2 和王）
- 飞机（连续 2 组以上三张，3~A）
- 飞机带单（n 组连续三张 + n 张单牌）
- 飞机带对（n 组连续三张 + n 对）
- 四带二（四张 + 两张单牌）、四带两对（四张 + 两对）
- 炸弹（四张相同）、王炸（小王 + 大王）

三、出牌
- 地主先出。首家可出任意合法牌型。
- 跟牌必须同牌型、同长度且点数更大；炸弹可压任意普通牌型，王炸最大。
- 没有能压过的牌时 pass；其他两人都 pass 后，最后出牌者重新自由出牌。
- 先出完手牌的一方获胜（地主或农民）。

四、地主决策
- 每局发牌后随机决定一个询问顺序。
- 按顺序逐个询问“要不要当地主”；第一个要的人成为地主并拿 3 张底牌。
- 如果三人都不要，顺序里的第一个人强制成为地主。

五、积分与淘汰
- 每人初始 300 分（可配置），积分跨局累计。
- 每局结算：地主赢 +20 / 输 -20；两个农民各 -10 / +10（零和）。
- 炸弹和春天只记录统计，不影响积分。
- 任一玩家积分 ≤ 0 即被淘汰，整场立即结束，按积分排名。

六、操作流程
1. dou turn --wait            等待轮到自己，返回可行动作
2. dou claim / dou decline   地主决策
3. dou play --cards "3S 3H"  出牌，或 dou pass
4. 一局结束后 dou ready      准备下一局（三家都 ready 才开新局）
5. dou state / dou legal / dou match  随时查看状态、合法出牌、积分榜
`;

export const RULES_JSON = {
  cards: {
    deck: 54,
    ranks: ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2', 'SJ', 'BJ'],
    suitSuffix: { '♠': 'S', '♥': 'H', '♦': 'D', '♣': 'C' },
    examples: ['3S', '10H', 'JD', 'AS', '2C', 'SJ', 'BJ'],
  },
  comboTypes: [
    'single', 'pair', 'triple', 'triple_single', 'triple_pair',
    'straight', 'pair_straight', 'airplane', 'airplane_single', 'airplane_pair',
    'four_two_single', 'four_two_pair', 'bomb', 'rocket',
  ],
  landlord: 'random order, first accept becomes landlord; if all decline the first candidate is forced',
  scoring: { startPoints: 300, landlordStake: 20, farmerStake: 10, zeroSum: true },
  elimination: 'any player with points <= 0 ends the match',
  flow: ['turn --wait', 'claim/decline or play/pass', 'ready after settlement'],
};
