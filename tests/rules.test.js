import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeck, parseCards, sortCards } from '../src/engine/cards.js';
import { beats, enumerateMoves, parseCombo } from '../src/engine/rules.js';

const cards = (...ids) => parseCards(ids);
const combo = (...ids) => parseCombo(cards(...ids));

test('deck has 54 unique cards and jokers', () => {
  const deck = createDeck();
  assert.equal(deck.length, 54);
  assert.equal(new Set(deck.map((c) => c.id)).size, 54);
  assert.ok(deck.some((c) => c.id === 'SJ' && c.rank === 16));
  assert.ok(deck.some((c) => c.id === 'BJ' && c.rank === 17));
});

test('card parsing accepts suit case, T and 10, and jokers', () => {
  const parsed = parseCards('3s 10H tD AS 2c SJ bj');
  assert.deepEqual(parsed.map((c) => c.id), ['3S', '10H', '10D', 'AS', '2C', 'SJ', 'BJ']);
});

test('recognizes basic combo types', () => {
  assert.equal(combo('3S').type, 'single');
  assert.equal(combo('3S', '3H').type, 'pair');
  assert.equal(combo('3S', '3H', '3D').type, 'triple');
  assert.equal(combo('3S', '3H', '3D', '4S').type, 'triple_single');
  assert.equal(combo('3S', '3H', '3D', '4S', '4H').type, 'triple_pair');
  assert.equal(combo('3S', '4S', '5S', '6S', '7S').type, 'straight');
  assert.equal(combo('3S', '3H', '4S', '4H', '5S', '5H').type, 'pair_straight');
  assert.equal(combo('3S', '3H', '3D', '4S', '4H', '4D').type, 'airplane');
  assert.equal(combo('3S', '3H', '3D', '4S', '4H', '4D', '5S', '6S').type, 'airplane_single');
  assert.equal(
    combo('3S', '3H', '3D', '4S', '4H', '4D', '5S', '5H', '6S', '6H').type,
    'airplane_pair',
  );
  assert.equal(combo('3S', '3H', '3D', '3C', '4S', '5S').type, 'four_two_single');
  assert.equal(combo('3S', '3H', '3D', '3C', '4S', '4H', '5S', '5H').type, 'four_two_pair');
  assert.equal(combo('3S', '3H', '3D', '3C').type, 'bomb');
  assert.equal(combo('SJ', 'BJ').type, 'rocket');
});

test('rejects illegal shapes', () => {
  assert.equal(combo('3S', '4S'), null);
  assert.equal(combo('3S', '4S', '5S', '6S'), null); // straight too short
  assert.equal(combo('2S', '3S', '4S', '5S', '6S'), null); // 2 in straight
  assert.equal(combo('3S', '3H', '4S', '4H'), null); // pair straight too short
  assert.equal(combo('3S', '3H', '3D', '4S', '4H', '4D', '5S', '5H', '6S', '6H', '7S'), null);
  assert.equal(combo('10S', 'JS', 'QS', 'KS', 'AS', '2S'), null); // 2 in straight
});

test('comparison rules', () => {
  const pair3 = combo('3S', '3H');
  const pair4 = combo('4S', '4H');
  assert.equal(beats(pair4, pair3), true);
  assert.equal(beats(pair3, pair4), false);
  assert.equal(beats(combo('3S', '4S', '5S', '6S', '7S'), combo('4S', '5S', '6S', '7S', '8S')), false);
  assert.equal(beats(combo('4S', '5S', '6S', '7S', '8S'), combo('3S', '4S', '5S', '6S', '7S')), true);
  // different chain length does not compare
  assert.equal(beats(combo('3S', '4S', '5S', '6S', '7S', '8S'), combo('3S', '4S', '5S', '6S', '7S')), false);
  // bomb / rocket
  assert.equal(beats(combo('3S', '3H', '3D', '3C'), combo('2S', '2H', '2D', '2C')), false);
  assert.equal(beats(combo('4S', '4H', '4D', '4C'), combo('3S', '3H', '3D', '3C')), true);
  assert.equal(beats(combo('4S', '4H', '4D', '4C'), combo('3S', '4S', '5S', '6S', '7S')), true);
  assert.equal(beats(combo('3S', '4S', '5S', '6S', '7S'), combo('4S', '4H', '4D', '4C')), false);
  assert.equal(beats(combo('SJ', 'BJ'), combo('2S', '2H', '2D', '2C')), true);
  assert.equal(beats(combo('2S', '2H', '2D', '2C'), combo('SJ', 'BJ')), false);
});

test('enumerates legal moves and filters by last combo', () => {
  const hand = cards('3S', '3H', '3D', '4S', '4H', '4D', '5S', '5H', '6S', '6H', '7S', '8S', '9S', '10S', 'JS', 'QS', 'KS', 'AS');
  const all = enumerateMoves(hand);
  assert.ok(all.length > 10);
  assert.ok(all.every((m) => m.combo && m.combo.label));
  assert.ok(all.some((m) => m.combo.type === 'triple'));
  assert.ok(all.some((m) => m.combo.type === 'straight' && m.combo.chain === 5));
  assert.ok(all.some((m) => m.combo.type === 'airplane_single'));

  const last = combo('4S', '4H');
  const following = enumerateMoves(hand, last);
  assert.ok(following.length > 0);
  assert.ok(following.every((m) => beats(m.combo, last)));

  const rocketLast = combo('SJ', 'BJ');
  assert.equal(enumerateMoves(hand, rocketLast).length, 0);
});

test('every enumerated move is parseable for random hands', () => {
  const deck = createDeck();
  for (let round = 0; round < 30; round++) {
    const shuffled = sortCards([...deck]).sort(() => Math.random() - 0.5);
    const hand = shuffled.slice(0, 17);
    const moves = enumerateMoves(hand);
    for (const move of moves) {
      const reparsed = parseCombo(move.cards);
      assert.ok(reparsed, `invalid move generated: ${move.cards.map((c) => c.id).join(' ')}`);
      assert.equal(reparsed.type, move.combo.type);
      assert.equal(reparsed.rank, move.combo.rank);
    }
  }
});
