// Card model, deck creation, parsing and formatting.
//
// Ranks (numeric): 3..10 => 3..10, J=11, Q=12, K=13, A=14, 2=15,
// small joker = 16, big joker = 17.
// Canonical card id: <RANK><SUIT>, e.g. 3S, 10H, JD, AS, 2C, and SJ / BJ for jokers.

const SUITS = ['S', 'H', 'D', 'C'];
const SUIT_ORDER = { S: 0, H: 1, D: 2, C: 3, J: 4 };
const RANK_LABEL = {
  3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9',
  10: '10', 11: 'J', 12: 'Q', 13: 'K', 14: 'A', 15: '2',
  16: '小王', 17: '大王',
};

export const SUIT_SYMBOL = { S: '♠', H: '♥', D: '♦', C: '♣', J: '' };

export function rankLabel(rank) {
  return RANK_LABEL[rank] ?? String(rank);
}

export const RANK_NAMES = RANK_LABEL;

export function createDeck() {
  const deck = [];
  for (const suit of SUITS) {
    for (let rank = 3; rank <= 15; rank++) {
      deck.push({ id: `${rankLabel(rank)}${suit}`, rank, suit });
    }
  }
  deck.push({ id: 'SJ', rank: 16, suit: 'J' });
  deck.push({ id: 'BJ', rank: 17, suit: 'J' });
  return deck;
}

export function cardById(id) {
  const cards = createDeck();
  const found = cards.find((c) => c.id === id);
  if (!found) throw new Error(`未知牌号: ${id}`);
  return found;
}

const RANK_ALIASES = {
  T: '10',
};

const TOKEN_RE = /^(10|[3-9TJQKA2])([SHDC])$/i;

export function parseCard(token) {
  if (token && typeof token === 'object' && token.id) {
    return cardById(token.id);
  }
  if (typeof token !== 'string') {
    throw new Error(`无法解析牌号: ${String(token)}`);
  }
  const raw = token.trim().toUpperCase();
  if (raw === 'SJ' || raw === '小王') return { id: 'SJ', rank: 16, suit: 'J' };
  if (raw === 'BJ' || raw === '大王') return { id: 'BJ', rank: 17, suit: 'J' };
  const m = raw.match(TOKEN_RE);
  if (!m) {
    throw new Error(`无法解析牌号: ${token}（示例: 3S 10H JD AS 2C SJ BJ）`);
  }
  let rankPart = m[1];
  if (RANK_ALIASES[rankPart]) rankPart = RANK_ALIASES[rankPart];
  const suit = m[2];
  let rank;
  if (rankPart === 'T' || rankPart === '10') rank = 10;
  else if (rankPart === 'J') rank = 11;
  else if (rankPart === 'Q') rank = 12;
  else if (rankPart === 'K') rank = 13;
  else if (rankPart === 'A') rank = 14;
  else if (rankPart === '2') rank = 15;
  else rank = Number(rankPart);
  return { id: `${rankLabel(rank)}${suit}`, rank, suit };
}

export function splitCardTokens(input) {
  if (Array.isArray(input)) {
    return input.flatMap((item) =>
      typeof item === 'string' ? item.split(/[\s,;，]+/).filter(Boolean) : [item],
    );
  }
  if (typeof input === 'string') {
    return input.split(/[\s,;，]+/).filter(Boolean);
  }
  if (input == null) return [];
  return [input];
}

export function parseCards(input) {
  const tokens = splitCardTokens(input);
  const cards = tokens.map(parseCard);
  const seen = new Set();
  for (const card of cards) {
    if (seen.has(card.id)) throw new Error(`重复的牌: ${card.id}`);
    seen.add(card.id);
  }
  return cards;
}

export function sortCards(cards) {
  return [...cards].sort((a, b) => {
    if (a.rank !== b.rank) return b.rank - a.rank;
    return (SUIT_ORDER[a.suit] ?? 9) - (SUIT_ORDER[b.suit] ?? 9);
  });
}

export function cardIds(cards) {
  return cards.map((c) => c.id);
}

export function sameCard(a, b) {
  return a.id === b.id;
}
