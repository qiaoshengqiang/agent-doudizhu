import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.js';

async function req(base, pathname, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers['x-seat-token'] = token;
  const res = await fetch(base + pathname, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}

test('HTTP API: create, join, long-poll, play a full round', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dou-test-'));
  const app = await startServer({ port: 0, host: '127.0.0.1', dataDir });
  t.after(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const base = app.url;

  const created = await req(base, '/api/tables', {
    method: 'POST',
    body: { name: '测试桌', seatName: 'alice', seed: 7 },
  });
  assert.equal(created.status, 200);
  assert.equal(created.data.ok, true);
  const id = created.data.tableId;
  const tokens = { [created.data.seat]: created.data.token };

  const bob = await req(base, `/api/tables/${id}/join`, { method: 'POST', body: { name: 'bob' } });
  const carol = await req(base, `/api/tables/${id}/join`, { method: 'POST', body: { name: 'carol' } });
  tokens[bob.data.seat] = bob.data.token;
  tokens[carol.data.seat] = carol.data.token;

  const spec = await req(base, `/api/tables/${id}/spectate`);
  assert.equal(spec.data.phase, 'landlord');
  assert.equal(spec.data.hands.map((h) => h.length).join(','), '17,17,17');
  const candidate = spec.data.currentSeat;

  // actionable seat returns immediately
  const waitNow = await req(base, `/api/tables/${id}/wait?mode=action&timeout=2000`, {
    token: tokens[candidate],
  });
  assert.equal(waitNow.data.timedOut, false);
  assert.equal(waitNow.data.yourTurn, true);

  // non-actionable seat times out
  const other = (candidate + 1) % 3;
  const waitTimeout = await req(base, `/api/tables/${id}/wait?mode=action&timeout=250`, {
    token: tokens[other],
  });
  assert.equal(waitTimeout.data.timedOut, true);

  // claim and play out the round
  const claim = await req(base, `/api/tables/${id}/claim`, { method: 'POST', body: {}, token: tokens[candidate] });
  assert.equal(claim.data.phase, 'playing');
  assert.equal(claim.data.landlordSeat, candidate);

  let guard = 0;
  let current = await req(base, `/api/tables/${id}/spectate`);
  while (current.data.phase === 'playing' && guard++ < 500) {
    const seat = current.data.currentSeat;
    const legal = await req(base, `/api/tables/${id}/legal`, { token: tokens[seat] });
    assert.equal(legal.status, 200);
    if (legal.data.moves.length > 0) {
      const play = await req(base, `/api/tables/${id}/play`, {
        method: 'POST',
        token: tokens[seat],
        body: { cards: legal.data.moves[0].cards },
      });
      assert.equal(play.data.ok, true);
    } else {
      const pass = await req(base, `/api/tables/${id}/pass`, {
        method: 'POST',
        token: tokens[seat],
        body: {},
      });
      assert.equal(pass.data.ok, true);
    }
    current = await req(base, `/api/tables/${id}/spectate`);
  }
  assert.ok(guard < 500);
  assert.ok(['settled', 'match_over'].includes(current.data.phase));
  assert.ok(current.data.roundResult);
  const deltas = current.data.roundResult.deltas;
  assert.equal(deltas.reduce((a, b) => a + b, 0), 0);
  const total = current.data.match.seats.reduce((sum, s) => sum + s.points, 0);
  assert.equal(total, 900);

  const events = await req(base, `/api/tables/${id}/events?since=0`, { token: tokens[0] });
  assert.ok(events.data.events.some((e) => e.type === 'play'));
  assert.ok(events.data.events.some((e) => e.type === 'round_settled'));
});

test('HTTP API: rejects bad tokens and illegal actions with typed errors', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dou-test-'));
  const app = await startServer({ port: 0, host: '127.0.0.1', dataDir });
  t.after(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const base = app.url;
  const created = await req(base, '/api/tables', { method: 'POST', body: { seatName: 'alice' } });
  const id = created.data.tableId;

  const noToken = await req(base, `/api/tables/${id}/state`);
  assert.equal(noToken.status, 401);
  assert.equal(noToken.data.error.code, 'AUTH');

  const badToken = await req(base, `/api/tables/${id}/claim`, {
    method: 'POST',
    body: {},
    token: 'nope',
  });
  assert.equal(badToken.status, 401);

  const join = await req(base, `/api/tables/${id}/join`, { method: 'POST', body: { name: 'bob' } });
  const carol = await req(base, `/api/tables/${id}/join`, { method: 'POST', body: { name: 'carol' } });
  const tokens = { [created.data.seat]: created.data.token, [join.data.seat]: join.data.token, [carol.data.seat]: carol.data.token };

  const spec = await req(base, `/api/tables/${id}/spectate`);
  const candidate = spec.data.currentSeat;
  const notCandidate = (candidate + 1) % 3;
  const wrongTurn = await req(base, `/api/tables/${id}/claim`, {
    method: 'POST',
    body: {},
    token: tokens[notCandidate],
  });
  assert.equal(wrongTurn.status, 400);
  assert.equal(wrongTurn.data.error.code, 'NOT_YOUR_TURN');

  await req(base, `/api/tables/${id}/claim`, { method: 'POST', body: {}, token: tokens[candidate] });
  const leader = candidate;
  const illegal = await req(base, `/api/tables/${id}/play`, {
    method: 'POST',
    token: tokens[leader],
    body: { cards: ['3S', '4S'] },
  });
  assert.equal(illegal.status, 400);
  assert.equal(illegal.data.error.code, 'ILLEGAL_MOVE');
});

test('HTTP API: tables and seat tokens survive a restart', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dou-test-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const app1 = await startServer({ port: 0, host: '127.0.0.1', dataDir });
  const created = await req(app1.url, '/api/tables', {
    method: 'POST',
    body: { name: '持久化桌', seatName: 'alice', seed: 99 },
  });
  const id = created.data.tableId;
  const token = created.data.token;
  await app1.close();

  const app2 = await startServer({ port: 0, host: '127.0.0.1', dataDir });
  t.after(() => app2.close());

  const list = await req(app2.url, '/api/tables');
  assert.ok(list.data.tables.some((x) => x.id === id));
  const state = await req(app2.url, `/api/tables/${id}/state`, { token });
  assert.equal(state.status, 200);
  assert.equal(state.data.you.name, 'alice');
  assert.equal(state.data.phase, 'waiting');
});
