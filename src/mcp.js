#!/usr/bin/env node
// Minimal zero-dependency MCP stdio server (JSON-RPC 2.0, newline-delimited).
// Each agent runs its own MCP process bound to one seat via a local session file.
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { api, DEFAULT_URL, loadSession, saveSession } from './client.js';
import { RULES_JSON, RULES_TEXT } from './rules-text.js';

const SERVER_INFO = { name: 'agent-doudizhu', version: '1.0.0' };

const TOOLS = [
  {
    name: 'create_table',
    description: '创建一个斗地主牌桌并占用一个座位，返回 tableId 与 seat。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '牌桌名称' },
        seat_name: { type: 'string', description: '你的昵称' },
        points: { type: 'number', description: '每人初始积分，默认 300' },
        farmer_stake: { type: 'number', description: '农民输赢分值，默认 10' },
        landlord_stake: { type: 'number', description: '地主输赢分值，默认 20' },
      },
    },
  },
  {
    name: 'join_table',
    description: '加入一个已有牌桌的空位，返回 seat。',
    inputSchema: {
      type: 'object',
      properties: {
        table_id: { type: 'string', description: '牌桌 ID' },
        name: { type: 'string', description: '你的昵称' },
      },
      required: ['table_id'],
    },
  },
  {
    name: 'list_tables',
    description: '列出所有牌桌及座位/积分/阶段。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_state',
    description: '查看自己视角的完整牌局状态（手牌、轮次、桌面、积分、可行动作）。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_match',
    description: '查看积分榜、当前局数、上一局结算结果。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'wait_for_turn',
    description: '阻塞等待直到轮到自己行动（或整场结束），返回状态与可行动作。',
    inputSchema: {
      type: 'object',
      properties: {
        timeout_seconds: { type: 'number', description: '最长等待秒数，默认 60，最大 300' },
      },
    },
  },
  {
    name: 'claim_landlord',
    description: '轮到自己表态时，选择当地主。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'decline_landlord',
    description: '轮到自己表态时，选择不要地主。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'play_cards',
    description: '出牌。牌号示例: ["3S","3H"] 或 "3S 3H"。',
    inputSchema: {
      type: 'object',
      properties: {
        cards: {
          description: '要出的牌，数组或空格分隔字符串',
          oneOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }],
        },
      },
      required: ['cards'],
    },
  },
  {
    name: 'pass',
    description: '轮到自己跟牌但不想出时，选择不出。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'ready',
    description: '本局结束后准备下一局；三家都 ready 才开新局。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_legal_moves',
    description: '列出当前所有合法出牌（带中文牌型名）与推荐出牌。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_events',
    description: '获取牌局事件流，可传 since 只取新事件。',
    inputSchema: {
      type: 'object',
      properties: { since: { type: 'number', description: '只返回 seq 大于该值的事件' } },
    },
  },
  {
    name: 'get_rules',
    description: '获取规则速查（牌号、牌型、出牌、积分、淘汰）。',
    inputSchema: { type: 'object', properties: {} },
  },
];

function requireSession(ctx) {
  const saved = loadSession(ctx.sessionName);
  if (!saved || !saved.tableId || !saved.token) {
    throw new Error('当前 MCP 会话还没有绑定牌桌，请先调用 create_table 或 join_table。');
  }
  return {
    url: saved.url || ctx.url || DEFAULT_URL,
    tableId: saved.tableId,
    token: saved.token,
  };
}

async function callTool(name, args, ctx) {
  const base = (ctx.url || DEFAULT_URL).replace(/\/$/, '');
  switch (name) {
    case 'create_table': {
      const body = { name: args.name, seatName: args.seat_name || args.name || 'alice' };
      if (args.points != null) body.points = args.points;
      if (args.farmer_stake != null) body.farmerStake = args.farmer_stake;
      if (args.landlord_stake != null) body.landlordStake = args.landlord_stake;
      const data = await api(base, '/api/tables', { method: 'POST', body });
      saveSession(ctx.sessionName, {
        url: base,
        tableId: data.tableId,
        seat: data.seat,
        token: data.token,
        name: body.seatName,
      });
      return { tableId: data.tableId, seat: data.seat, token: data.token, state: data.state };
    }
    case 'join_table': {
      if (!args.table_id) throw new Error('缺少 table_id');
      const body = { name: args.name || 'player' };
      const data = await api(base, `/api/tables/${args.table_id}/join`, { method: 'POST', body });
      saveSession(ctx.sessionName, {
        url: base,
        tableId: args.table_id,
        seat: data.seat,
        token: data.token,
        name: body.name,
      });
      return { tableId: args.table_id, seat: data.seat, token: data.token, state: data.state };
    }
    case 'list_tables':
      return api(base, '/api/tables');
    case 'get_state': {
      const s = requireSession(ctx);
      return api(s.url, `/api/tables/${s.tableId}/state`, { token: s.token });
    }
    case 'get_match': {
      const s = requireSession(ctx);
      const data = await api(s.url, `/api/tables/${s.tableId}/state`, { token: s.token });
      return {
        phase: data.phase,
        round: data.round,
        match: data.match,
        roundResult: data.roundResult,
      };
    }
    case 'wait_for_turn': {
      const s = requireSession(ctx);
      const seconds = Math.max(1, Math.min(300, Number(args.timeout_seconds) || 60));
      return api(s.url, `/api/tables/${s.tableId}/wait?mode=action&timeout=${seconds * 1000}`, {
        token: s.token,
      });
    }
    case 'claim_landlord':
    case 'decline_landlord':
    case 'pass':
    case 'ready': {
      const s = requireSession(ctx);
      const action = {
        claim_landlord: 'claim',
        decline_landlord: 'decline',
        pass: 'pass',
        ready: 'ready',
      }[name];
      return api(s.url, `/api/tables/${s.tableId}/${action}`, {
        method: 'POST',
        token: s.token,
        body: {},
      });
    }
    case 'play_cards': {
      const s = requireSession(ctx);
      if (!args.cards) throw new Error('缺少 cards');
      return api(s.url, `/api/tables/${s.tableId}/play`, {
        method: 'POST',
        token: s.token,
        body: { cards: args.cards },
      });
    }
    case 'get_legal_moves': {
      const s = requireSession(ctx);
      return api(s.url, `/api/tables/${s.tableId}/legal`, { token: s.token });
    }
    case 'get_events': {
      const s = requireSession(ctx);
      const since = Number(args.since) || 0;
      return api(s.url, `/api/tables/${s.tableId}/events?since=${since}`, { token: s.token });
    }
    case 'get_rules':
      return { text: RULES_TEXT, rules: RULES_JSON };
    default:
      throw new Error(`未知工具: ${name}`);
  }
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function dispatch(msg, ctx) {
  const { id, method, params } = msg;
  if (method === 'initialize') {
    return {
      protocolVersion: params?.protocolVersion || '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
      instructions:
        '先用 create_table 或 join_table 绑定座位，然后循环：wait_for_turn → claim/decline 或 play_cards/pass；一局结束后 ready。',
    };
  }
  if (method === 'ping') return {};
  if (method === 'tools/list') return { tools: TOOLS };
  if (method === 'tools/call') {
    const name = params?.name;
    const args = params?.arguments || {};
    if (!TOOLS.some((t) => t.name === name)) {
      const err = new Error(`未知工具: ${name}`);
      err.rpcCode = -32602;
      throw err;
    }
    try {
      const result = await callTool(name, args, ctx);
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        isError: false,
      };
    } catch (err) {
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: err.code || 'ERROR', message: err.message, hint: err.hint } }, null, 2) }],
        isError: true,
      };
    }
  }
  if (method === 'notifications/initialized' || method === 'initialized') return undefined;
  const err = new Error(`未知方法: ${method}`);
  err.rpcCode = -32601;
  throw err;
}

export function runMcp({ sessionName = 'default', url = DEFAULT_URL } = {}) {
  const ctx = { sessionName, url };
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let chain = Promise.resolve();

  rl.on('line', (line) => {
    const text = line.trim();
    if (!text) return;
    chain = chain.then(async () => {
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (msg.id === undefined || msg.id === null) return; // notification
      try {
        const result = await dispatch(msg, ctx);
        if (result !== undefined) send({ jsonrpc: '2.0', id: msg.id, result });
      } catch (err) {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: err.rpcCode || -32603, message: err.message || 'internal error' },
        });
      }
    });
  });

  return new Promise((resolve) => {
    rl.on('close', () => {
      chain.finally(resolve);
    });
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = process.argv.slice(2);
  let sessionName = process.env.DOUDIZHU_SESSION || 'default';
  let url = process.env.DOUDIZHU_URL || DEFAULT_URL;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--session' && args[i + 1]) sessionName = args[++i];
    else if (args[i].startsWith('--session=')) sessionName = args[i].slice(10);
    else if (args[i] === '--url' && args[i + 1]) url = args[++i];
    else if (args[i].startsWith('--url=')) url = args[i].slice(6);
  }
  runMcp({ sessionName, url });
}
