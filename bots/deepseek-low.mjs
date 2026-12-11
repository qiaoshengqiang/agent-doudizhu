// deepseek low —— 一个朴素的贪心斗地主 bot。
// 用 CLI 与服务器交互：轮到自己就用 legal 的推荐出牌，能不管就不管；叫地主看手牌质量。
import { execFileSync } from 'node:child_process';

const SESSION = 'deepseek low';

function dou(...args) {
  try {
    const out = execFileSync('node', ['src/cli.js', ...args, '--session', SESSION], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(out);
  } catch (err) {
    const out = err.stdout?.toString().trim();
    if (out) {
      try { return JSON.parse(out); } catch { /* ignore */ }
    }
    return null;
  }
}

const CARD_VALUE = { 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, 10: 10, J: 11, Q: 12, K: 13, A: 14, 2: 16, SJ: 18, BJ: 19 };
const valueOf = (card) => {
  if (card.startsWith('BJ')) return CARD_VALUE.BJ;
  if (card.startsWith('SJ')) return CARD_VALUE.SJ;
  return CARD_VALUE[card.slice(0, -1)] ?? CARD_VALUE[card.slice(0, 1)] ?? 0;
};

function shouldClaim(hand = []) {
  const ranks = hand.map(valueOf);
  const twos = ranks.filter((v) => v >= 16).length;
  const aces = ranks.filter((v) => v === 14).length;
  const kings = ranks.filter((v) => v === 13).length;
  const hasBomb = (() => {
    const counts = {};
    for (const c of hand) {
      const r = c.slice(0, -1);
      counts[r] = (counts[r] || 0) + 1;
    }
    return Object.values(counts).some((n) => n === 4);
  })();
  return twos * 2 + aces + kings * 0.5 + (hasBomb ? 3 : 0) >= 5;
}

function pickPlay(state, legal) {
  const moves = legal?.moves || [];
  if (moves.length === 0) return null;
  const nonBomb = moves.filter((m) => !['bomb', 'rocket'].includes(m.combo?.type));
  const pool = nonBomb.length > 0 ? nonBomb : moves;

  // 自由出牌：优先甩长牌型，把散牌留到后面；对手手牌少时不乱甩大牌。
  if (!state.mustBeat) {
    const sorted = [...pool].sort((a, b) => {
      if (b.cards.length !== a.cards.length) return b.cards.length - a.cards.length;
      return valueOf(a.cards[0]) - valueOf(b.cards[0]);
    });
    return sorted[0];
  }

  // 跟牌：默认出最小的能压住的牌，只有当对手手牌 ≤ 2 时才舍得用大牌。
  const minRival = Math.min(
    ...state.seats.filter((s) => s.seat !== state.you.seat).map((s) => s.cards),
  );
  if (minRival <= 2 && nonBomb.length > 0) return nonBomb[nonBomb.length - 1];
  return pool[0];
}

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

log('bot 启动，等待牌桌 ' + (process.env.DOUDIZHU_TABLE || ''));
while (true) {
  const state = dou('turn', '--wait', '--timeout', '120');
  if (!state) {
    log('请求失败，5 秒后重试');
    await sleep(5000);
    continue;
  }
  if (state.ok === false) {
    log('服务错误：' + state.error?.code);
    await sleep(5000);
    continue;
  }
  if (state.timedOut) continue;
  if (state.phase === 'match_over') { log('整场结束'); break; }
  if (state.phase === 'waiting') { await sleep(3000); continue; }

  const actions = (state.actions || []).map((a) => a.type);
  log('轮到我', state.phase, actions.join('/'), '手牌', state.you?.hand?.length ?? 0, '积分', state.you?.points);

  if (actions.includes('claim')) {
    const want = shouldClaim(state.you?.hand);
    log(want ? '叫地主' : '不叫');
    dou(want ? 'claim' : 'decline');
  } else if (actions.includes('ready')) {
    log('准备下一局');
    dou('ready');
  } else if (actions.includes('play') || actions.includes('pass')) {
    const legal = dou('legal');
    const move = pickPlay(state, legal);
    if (move) {
      log('出牌', move.label || move.cards.join(' '));
      const res = dou('play', '--cards', move.cards.join(' '));
      if (res?.ok === false) {
        log('出牌被拒：' + res.error?.code + '，改 pass');
        dou('pass');
      }
    } else {
      log('不出');
      dou('pass');
    }
  }
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
