import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { startServer } from '../src/server.js';

const exec = promisify(execFile);
const CLI = path.resolve('src/cli.js');

function runCli(args, cwd) {
  return exec(process.execPath, [CLI, ...args], { cwd, timeout: 15000 });
}

test('CLI: ping / new / join / state / show', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dou-cli-'));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dou-cli-work-'));
  const app = await startServer({ port: 0, host: '127.0.0.1', dataDir });
  t.after(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  const ping = await runCli(['ping', '--url', app.url], workDir);
  const pingJson = JSON.parse(ping.stdout.trim());
  assert.equal(pingJson.ok, true);

  const created = await runCli(
    ['new', '--name', 'CLI桌', '--seat', 'alice', '--url', app.url, '--session', 'alice'],
    workDir,
  );
  const createdJson = JSON.parse(created.stdout.trim());
  assert.equal(createdJson.ok, true);
  assert.ok(createdJson.tableId);
  assert.ok(createdJson.token);
  const tableId = createdJson.tableId;

  const join = await runCli(
    ['join', tableId, '--name', 'bob', '--url', app.url, '--session', 'bob'],
    workDir,
  );
  const joinJson = JSON.parse(join.stdout.trim());
  assert.equal(joinJson.ok, true);
  const carol = await runCli(
    ['join', tableId, '--name', 'carol', '--url', app.url, '--session', 'carol'],
    workDir,
  );
  assert.equal(JSON.parse(carol.stdout.trim()).ok, true);

  const state = await runCli(['state', '--session', 'alice', '--url', app.url], workDir);
  const stateJson = JSON.parse(state.stdout.trim());
  assert.equal(stateJson.ok, true);
  assert.equal(stateJson.phase, 'landlord');
  assert.equal(stateJson.you.name, 'alice');

  const show = await runCli(['show', '--session', 'alice', '--url', app.url], workDir);
  assert.match(show.stdout, /CLI桌/);
  assert.match(show.stdout, /我的手牌/);

  const rules = await runCli(['rules', '--json'], workDir);
  assert.ok(JSON.parse(rules.stdout.trim()).comboTypes.length > 10);

  // play through the CLI: claim, find a legal move, play it
  const spec = await fetch(`${app.url}/api/tables/${tableId}/spectate`).then((r) => r.json());
  const candidateSession = ['alice', 'bob', 'carol'][spec.currentSeat];
  const claimed = await runCli(['claim', '--session', candidateSession, '--url', app.url], workDir);
  const claimedJson = JSON.parse(claimed.stdout.trim());
  assert.equal(claimedJson.phase, 'playing');
  assert.equal(claimedJson.landlordSeat, spec.currentSeat);

  const legal = await runCli(['legal', '--session', candidateSession, '--url', app.url], workDir);
  const legalJson = JSON.parse(legal.stdout.trim());
  assert.ok(legalJson.moves.length > 0);
  const cards = legalJson.moves[0].cards.join(' ');
  const played = await runCli(
    ['play', '--cards', cards, '--session', candidateSession, '--url', app.url],
    workDir,
  );
  const playedJson = JSON.parse(played.stdout.trim());
  assert.equal(playedJson.ok, true);
  assert.ok(playedJson.you.hand.length < 20);
});

test('CLI: turn --wait exits 5 on timeout and 0 when actionable', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dou-cli-'));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dou-cli-work-'));
  const app = await startServer({ port: 0, host: '127.0.0.1', dataDir });
  t.after(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  const created = await runCli(
    ['new', '--name', '等待桌', '--seat', 'alice', '--url', app.url, '--session', 'alice'],
    workDir,
  );
  const tableId = JSON.parse(created.stdout.trim()).tableId;
  await runCli(['join', tableId, '--name', 'bob', '--url', app.url, '--session', 'bob'], workDir);
  await runCli(['join', tableId, '--name', 'carol', '--url', app.url, '--session', 'carol'], workDir);

  // find the current candidate through alice's state
  const state = JSON.parse(
    (await runCli(['state', '--session', 'alice', '--url', app.url], workDir)).stdout.trim(),
  );
  const sessions = ['alice', 'bob', 'carol'];
  const candidateSession = sessions[state.currentSeat];

  const actionable = await runCli(
    ['turn', '--wait', '--timeout', '5', '--session', candidateSession, '--url', app.url],
    workDir,
  );
  assert.equal(JSON.parse(actionable.stdout.trim()).timedOut, false);

  const otherSession = sessions[(state.currentSeat + 1) % 3];
  let timedOutCode = 0;
  try {
    await runCli(
      ['turn', '--wait', '--timeout', '2', '--session', otherSession, '--url', app.url],
      workDir,
    );
  } catch (err) {
    timedOutCode = err.code;
  }
  assert.equal(timedOutCode, 5);

  // non-waiting turn exits 2 for a seat that is not on turn
  let idleCode = 0;
  try {
    await runCli(['turn', '--session', otherSession, '--url', app.url], workDir);
  } catch (err) {
    idleCode = err.code;
  }
  assert.equal(idleCode, 2);
});
