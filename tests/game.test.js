import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../src/engine/game.js';
import { enumerateMoves } from '../src/engine/rules.js';

function makeGame(opts = {}) {
  const game = new Game({ seed: 42, ...opts });
  game.join('alice');
  game.join('bob');
  game.join('carol');
  return game;
}

function playOneRound(game, maxSteps = 500) {
  let steps = 0;
  while (game.phase === 'playing' && steps++ < maxSteps) {
    const seat = game.currentSeat;
    const moves = enumerateMoves(game.hands[seat], game.lastPlay ? game.lastPlay.combo : null);
    if (moves.length > 0) {
      game.play(seat, moves[0].cards.map((c) => c.id));
    } else {
      game.pass(seat);
    }
  }
  assert.ok(steps < maxSteps, 'round should finish');
}

test('third join starts the first round and deals 17/17/17 + 3', () => {
  const game = makeGame();
  assert.equal(game.phase, 'landlord');
  assert.equal(game.round, 1);
  assert.deepEqual(game.hands.map((h) => h.length), [17, 17, 17]);
  assert.equal(game.bottom.length, 3);
  assert.equal(game.seats.length, 3);
});

test('claim makes the current candidate landlord and reveals bottom cards', () => {
  const game = makeGame();
  const candidate = game.currentSeat;
  const handBefore = game.hands[candidate].length;
  game.claim(candidate);
  assert.equal(game.phase, 'playing');
  assert.equal(game.landlordSeat, candidate);
  assert.equal(game.currentSeat, candidate);
  assert.equal(game.hands[candidate].length, handBefore + 3);
  assert.equal(game.bottomRevealed, true);
  assert.equal(game.seats.length, 3);
});

test('if everyone declines, the first candidate is forced landlord', () => {
  const game = makeGame();
  const order = [...game.order];
  game.decline(order[0]);
  game.decline(order[1]);
  game.decline(order[2]);
  assert.equal(game.phase, 'playing');
  assert.equal(game.landlordSeat, order[0]);
  assert.equal(game.currentSeat, order[0]);
  assert.equal(game.bottomRevealed, true);
});

test('a full round settles with zero-sum points', () => {
  const game = makeGame();
  game.claim(game.currentSeat);
  playOneRound(game);
  assert.ok(game.phase === 'settled' || game.phase === 'match_over');
  const result = game.roundResult;
  assert.ok(result);
  assert.equal(result.deltas.reduce((a, b) => a + b, 0), 0);
  const total = game.seats.reduce((sum, s) => sum + s.points, 0);
  assert.equal(total, 300 * 3);
});

test('all three ready starts the next round', () => {
  const game = makeGame();
  game.claim(game.currentSeat);
  playOneRound(game);
  assert.equal(game.phase, 'settled');
  const round = game.round;
  for (const s of game.seats) game.ready(s.seat);
  assert.equal(game.round, round + 1);
  assert.equal(game.phase, 'landlord');
  assert.deepEqual(game.hands.map((h) => h.length), [17, 17, 17]);
});

test('points reaching zero ends the match immediately', () => {
  const game = makeGame({ startPoints: 10 });
  game.claim(game.currentSeat);
  playOneRound(game);
  assert.equal(game.phase, 'match_over');
  assert.equal(game.matchOver, true);
  assert.ok(game.roundResult.eliminated.length >= 1);
  assert.ok(game.roundResult.finalRanking.length === 3);
  const loser = game.seats.find((s) => s.points <= 0);
  assert.ok(loser);
});

test('illegal actions raise typed errors', () => {
  const game = makeGame();
  const candidate = game.currentSeat;
  const other = (candidate + 1) % 3;
  assert.throws(() => game.claim(other), (err) => err.code === 'NOT_YOUR_TURN');
  game.claim(candidate);
  assert.equal(game.phase, 'playing');
  const leader = game.currentSeat;
  assert.throws(() => game.pass(leader), (err) => err.code === 'ILLEGAL_MOVE');
  assert.throws(() => game.play(leader, ['BJ', 'SJ']), (err) => err.code === 'ILLEGAL_MOVE');
});

test('turn order skips back to the leader after two passes', () => {
  const game = makeGame();
  game.claim(game.currentSeat);
  const leader = game.currentSeat;
  const first = enumerateMoves(game.hands[leader])[0];
  game.play(leader, first.cards.map((c) => c.id));
  const b = (leader + 1) % 3;
  const c = (leader + 2) % 3;
  if (game.phase !== 'playing') return;
  game.pass(b);
  if (game.phase !== 'playing') return;
  game.pass(c);
  assert.equal(game.currentSeat, leader);
  assert.equal(game.lastPlay, null);
});
