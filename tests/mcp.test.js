import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { startServer } from '../src/server.js';

const MCP = path.resolve('src/mcp.js');

function createMcp(url, session, cwd) {
  const child = spawn(process.execPath, [MCP, '--session', session, '--url', url], {
    cwd,
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  let buffer = '';
  let nextId = 1;
  const pending = new Map();
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id != null && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    }
  });
  function request(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP timeout: ${method}`));
      }, 10000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }
  async function tool(name, args = {}) {
    const result = await request('tools/call', { name, arguments: args });
    const text = result.content?.[0]?.text || '{}';
    const data = JSON.parse(text);
    if (result.isError) throw new Error(data.error?.message || `${name} failed`);
    return data;
  }
  return { child, request, tool, close: () => child.kill() };
}

test('MCP: initialize, tools/list, create/join/get_state', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dou-mcp-'));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dou-mcp-work-'));
  const app = await startServer({ port: 0, host: '127.0.0.1', dataDir });
  const clients = [];
  t.after(async () => {
    for (const c of clients) c.close();
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  const alice = createMcp(app.url, 'alice', workDir);
  clients.push(alice);

  const init = await alice.request('initialize', { protocolVersion: '2024-11-05' });
  assert.equal(init.serverInfo.name, 'agent-doudizhu');
  assert.ok(init.capabilities.tools);

  alice.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

  const list = await alice.request('tools/list', {});
  assert.ok(list.tools.some((tool) => tool.name === 'create_table'));
  assert.ok(list.tools.some((tool) => tool.name === 'wait_for_turn'));

  const created = await alice.tool('create_table', { name: 'MCP桌', seat_name: 'alice' });
  assert.ok(created.tableId);
  assert.equal(created.seat, 0);

  const rules = await alice.tool('get_rules');
  assert.ok(rules.rules.comboTypes.includes('rocket'));

  const bob = createMcp(app.url, 'bob', workDir);
  clients.push(bob);
  await bob.request('initialize', { protocolVersion: '2024-11-05' });
  const joined = await bob.tool('join_table', { table_id: created.tableId, name: 'bob' });
  assert.equal(joined.seat, 1);

  const carol = createMcp(app.url, 'carol', workDir);
  clients.push(carol);
  await carol.request('initialize', { protocolVersion: '2024-11-05' });
  const joined2 = await carol.tool('join_table', { table_id: created.tableId, name: 'carol' });
  assert.equal(joined2.seat, 2);

  const state = await alice.tool('get_state');
  assert.equal(state.phase, 'landlord');
  assert.equal(state.seats.length, 3);
  assert.equal(state.you.name, 'alice');

  const tables = await carol.tool('list_tables');
  assert.equal(tables.tables.length, 1);
  assert.equal(tables.tables[0].id, created.tableId);
});
