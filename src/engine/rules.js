// Combo recognition, comparison and legal move enumeration.
import { rankLabel, sortCards } from './cards.js';

const MAX_MOVES = 4000;
const MAX_CHAIN_RANK = 14; // straights / airplanes may not include 2 or jokers

function isConsecutive(ranks) {
  if (ranks.length === 0) return false;
  const sorted = [...ranks].sort((a, b) => a - b);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] !== sorted[i - 1] + 1) return false;
  }
  return true;
}

function windows(arr, k) {
  const out = [];
  for (let i = 0; i + k <= arr.length; i++) out.push(arr.slice(i, i + k));
  return out;
}

function comboLabel(c) {
  const { type, rank, size, chain } = c;
  const low =
    type === 'straight'
      ? rank - size + 1
      : ['pair_straight', 'airplane', 'airplane_single', 'airplane_pair'].includes(type)
        ? rank - chain + 1
        : rank;
  switch (type) {
    case 'single': return `单张${rankLabel(rank)}`;
    case 'pair': return `对${rankLabel(rank)}`;
    case 'triple': return `三张${rankLabel(rank)}`;
    case 'triple_single': return `三带一${rankLabel(rank)}`;
    case 'triple_pair': return `三带二${rankLabel(rank)}`;
    case 'straight': return `顺子${rankLabel(low)}-${rankLabel(rank)}`;
    case 'pair_straight': return `连对${rankLabel(low)}-${rankLabel(rank)}`;
    case 'airplane': return `飞机${rankLabel(low)}-${rankLabel(rank)}`;
    case 'airplane_single': return `飞机带单${rankLabel(low)}-${rankLabel(rank)}`;
    case 'airplane_pair': return `飞机带对${rankLabel(low)}-${rankLabel(rank)}`;
    case 'four_two_single': return `四带二${rankLabel(rank)}`;
    case 'four_two_pair': return `四带两对${rankLabel(rank)}`;
    case 'bomb': return `炸弹${rankLabel(rank)}`;
    case 'rocket': return '王炸';
    default: return type;
  }
}

function mk(type, rank, size, chain) {
  const combo = { type, rank, size, chain: chain ?? 1 };
  combo.label = comboLabel(combo);
  return combo;
}

/**
 * Parse a list of card objects into a combo descriptor, or null if illegal.
 */
export function parseCombo(cards) {
  if (!Array.isArray(cards) || cards.length === 0) return null;
  const n = cards.length;
  const counts = new Map();
  for (const c of cards) counts.set(c.rank, (counts.get(c.rank) || 0) + 1);
  const entries = [...counts.entries()].sort((a, b) => a[0] - b[0]);
  const ranks = entries.map((e) => e[0]);
  const sizes = entries.map((e) => e[1]);
  const byRank = (k) => entries.filter((e) => e[1] === k).map((e) => e[0]);

  if (n === 2 && counts.get(16) === 1 && counts.get(17) === 1) return mk('rocket', 17, n);
  if (n === 4 && entries.length === 1) return mk('bomb', ranks[0], n);
  if (n === 1) return mk('single', ranks[0], n);
  if (n === 2 && entries.length === 1) return mk('pair', ranks[0], n);
  if (n === 3 && entries.length === 1) return mk('triple', ranks[0], n);
  if (n === 4 && entries.length === 2 && sizes.includes(3)) return mk('triple_single', byRank(3)[0], n);
  if (n === 5 && entries.length === 2 && sizes.includes(3) && sizes.includes(2)) {
    return mk('triple_pair', byRank(3)[0], n);
  }

  if (
    n >= 5 &&
    entries.length === n &&
    ranks.every((r) => r >= 3 && r <= MAX_CHAIN_RANK) &&
    isConsecutive(ranks)
  ) {
    return mk('straight', ranks[ranks.length - 1], n, n);
  }

  if (
    n >= 6 &&
    n % 2 === 0 &&
    entries.length === n / 2 &&
    sizes.every((s) => s === 2) &&
    ranks.every((r) => r >= 3 && r <= MAX_CHAIN_RANK) &&
    isConsecutive(ranks)
  ) {
    return mk('pair_straight', ranks[ranks.length - 1], n, entries.length);
  }

  if (
    n >= 6 &&
    n % 3 === 0 &&
    entries.length === n / 3 &&
    sizes.every((s) => s === 3) &&
    ranks.every((r) => r >= 3 && r <= MAX_CHAIN_RANK) &&
    isConsecutive(ranks)
  ) {
    return mk('airplane', ranks[ranks.length - 1], n, entries.length);
  }

  if (n >= 8 && n % 4 === 0) {
    const k = n / 4;
    const tripleRanks = ranks.filter((r) => (counts.get(r) || 0) >= 3 && r >= 3 && r <= MAX_CHAIN_RANK);
    for (const win of windows(tripleRanks, k)) {
      if (!isConsecutive(win)) continue;
      const rest = new Map(counts);
      for (const r of win) rest.set(r, rest.get(r) - 3);
      let restTotal = 0;
      let ok = true;
      for (const [r, c] of rest.entries()) {
        if (c <= 0) continue;
        if (win.includes(r) || c >= 3) { ok = false; break; }
        restTotal += c;
      }
      if (ok && restTotal === k) return mk('airplane_single', win[win.length - 1], n, k);
    }
  }

  if (n >= 10 && n % 5 === 0) {
    const k = n / 5;
    const tripleRanks = ranks.filter((r) => (counts.get(r) || 0) >= 3 && r >= 3 && r <= MAX_CHAIN_RANK);
    for (const win of windows(tripleRanks, k)) {
      if (!isConsecutive(win)) continue;
      const rest = new Map(counts);
      for (const r of win) rest.set(r, rest.get(r) - 3);
      let pairs = 0;
      let ok = true;
      for (const [r, c] of rest.entries()) {
        if (c <= 0) continue;
        if (win.includes(r) || c !== 2) { ok = false; break; }
        pairs++;
      }
      if (ok && pairs === k) return mk('airplane_pair', win[win.length - 1], n, k);
    }
  }

  if (n === 6) {
    const four = ranks.find((r) => counts.get(r) === 4);
    if (four !== undefined) return mk('four_two_single', four, n, 1);
  }

  if (n === 8) {
    const four = ranks.find((r) => counts.get(r) === 4);
    if (four !== undefined) {
      const rest = entries.filter(([r]) => r !== four);
      if (rest.length === 2 && rest.every(([, c]) => c === 2)) {
        return mk('four_two_pair', four, n, 1);
      }
    }
  }

  return null;
}

export function comboTypeLabel(type) {
  const map = {
    single: '单张', pair: '对子', triple: '三张', triple_single: '三带一', triple_pair: '三带二',
    straight: '顺子', pair_straight: '连对', airplane: '飞机', airplane_single: '飞机带单',
    airplane_pair: '飞机带对', four_two_single: '四带二', four_two_pair: '四带两对',
    bomb: '炸弹', rocket: '王炸',
  };
  return map[type] || type;
}

export function beats(a, b) {
  if (!a) return false;
  if (!b) return true;
  if (a.type === 'rocket') return true;
  if (b.type === 'rocket') return false;
  if (a.type === 'bomb') return b.type !== 'bomb' || a.rank > b.rank;
  if (b.type === 'bomb') return false;
  if (a.type !== b.type) return false;
  if (a.chain !== b.chain) return false;
  return a.rank > b.rank;
}

function combinations(arr, k) {
  const out = [];
  const cur = [];
  const rec = (start) => {
    if (cur.length === k) {
      out.push([...cur]);
      return;
    }
    for (let i = start; i < arr.length; i++) {
      cur.push(arr[i]);
      rec(i + 1);
      cur.pop();
    }
  };
  rec(0);
  return out;
}

function bombish(combo) {
  return combo.type === 'bomb' || combo.type === 'rocket';
}

/**
 * Enumerate all legal moves from `hand`. If `lastCombo` is provided, only
 * moves that beat it are returned (so pass is the only other option).
 * Returns [{ cards: Card[], combo }].
 */
export function enumerateMoves(hand, lastCombo = null) {
  const moves = [];
  const seen = new Set();
  if (!hand || hand.length === 0) return moves;

  const byRank = new Map();
  for (const c of [...hand].sort((a, b) => a.rank - b.rank)) {
    if (!byRank.has(c.rank)) byRank.set(c.rank, []);
    byRank.get(c.rank).push(c);
  }
  const ranks = [...byRank.keys()].sort((a, b) => a - b);

  const push = (cards) => {
    if (moves.length >= MAX_MOVES) return;
    const key = cards.map((c) => c.id).sort().join(',');
    if (seen.has(key)) return;
    const combo = parseCombo(cards);
    if (!combo) return;
    if (lastCombo && !beats(combo, lastCombo)) return;
    seen.add(key);
    moves.push({ cards, combo });
  };

  for (const r of ranks) {
    const group = byRank.get(r);
    push([group[0]]);
    if (group.length >= 2) push(group.slice(0, 2));
    if (group.length >= 3) push(group.slice(0, 3));
    if (group.length === 4) push(group.slice(0, 4));
  }

  if (byRank.has(16) && byRank.has(17)) push([byRank.get(16)[0], byRank.get(17)[0]]);

  // triple + kickers
  for (const r of ranks) {
    const group = byRank.get(r);
    if (group.length < 3) continue;
    for (const k of ranks) {
      if (k === r) continue;
      const kicker = byRank.get(k);
      push([...group.slice(0, 3), kicker[0]]);
      if (kicker.length >= 2) push([...group.slice(0, 3), ...kicker.slice(0, 2)]);
    }
  }

  // straights
  for (let len = 5; len <= 12; len++) {
    for (let start = 3; start + len - 1 <= MAX_CHAIN_RANK; start++) {
      const cards = [];
      let ok = true;
      for (let r = start; r < start + len; r++) {
        const group = byRank.get(r);
        if (!group) { ok = false; break; }
        cards.push(group[0]);
      }
      if (ok) push(cards);
    }
  }

  // pair straights
  for (let len = 3; len <= 10; len++) {
    for (let start = 3; start + len - 1 <= MAX_CHAIN_RANK; start++) {
      const cards = [];
      let ok = true;
      for (let r = start; r < start + len; r++) {
        const group = byRank.get(r);
        if (!group || group.length < 2) { ok = false; break; }
        cards.push(...group.slice(0, 2));
      }
      if (ok) push(cards);
    }
  }

  // airplanes (pure, + single wings, + pair wings)
  for (let k = 2; k <= 6; k++) {
    for (let start = 3; start + k - 1 <= MAX_CHAIN_RANK; start++) {
      const winRanks = [];
      const base = [];
      let ok = true;
      for (let r = start; r < start + k; r++) {
        const group = byRank.get(r);
        if (!group || group.length < 3) { ok = false; break; }
        winRanks.push(r);
        base.push(...group.slice(0, 3));
      }
      if (!ok) continue;
      push(base);

      const pool = [];
      for (const r of ranks) {
        if (winRanks.includes(r)) continue;
        pool.push(...byRank.get(r).slice(0, 2));
      }
      for (const wings of combinations(pool, k)) push([...base, ...wings]);

      const pairRanks = ranks.filter((r) => !winRanks.includes(r) && byRank.get(r).length >= 2);
      for (const wingRanks of combinations(pairRanks, k)) {
        const cards = [...base];
        for (const r of wingRanks) cards.push(...byRank.get(r).slice(0, 2));
        push(cards);
      }
    }
  }

  // four with two singles / two pairs
  for (const r of ranks) {
    const group = byRank.get(r);
    if (group.length !== 4) continue;
    const rest = hand.filter((c) => c.rank !== r);
    for (const pair of combinations(rest, 2)) push([...group.slice(0, 4), ...pair]);
    const pairRanks = ranks.filter((x) => x !== r && byRank.get(x).length >= 2);
    for (const wingRanks of combinations(pairRanks, 2)) {
      const cards = [...group.slice(0, 4)];
      for (const x of wingRanks) cards.push(...byRank.get(x).slice(0, 2));
      push(cards);
    }
  }

  moves.sort((a, b) => {
    const ba = bombish(a.combo) ? 1 : 0;
    const bb = bombish(b.combo) ? 1 : 0;
    if (ba !== bb) return ba - bb;
    if (a.combo.chain !== b.combo.chain) return b.combo.chain - a.combo.chain;
    if (a.combo.rank !== b.combo.rank) return a.combo.rank - b.combo.rank;
    return b.cards.length - a.cards.length;
  });

  return moves;
}

export function recommendedMove(moves) {
  return moves.length > 0 ? moves[0] : null;
}

export { sortCards };
