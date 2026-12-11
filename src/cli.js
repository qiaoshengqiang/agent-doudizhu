#!/usr/bin/env node
// Agent-facing CLI. Every command prints JSON by default.
import { startServer } from './server.js';
import { api, ApiError, DEFAULT_URL, loadSession, saveSession } from './client.js';
import { RULES_JSON, RULES_TEXT } from './rules-text.js';

const EXIT_CODES = {
  NOT_YOUR_TURN: 2,
  ILLEGAL_MOVE: 3,
  WRONG_PHASE: 3,
  ALREADY_READY: 3,
  NOT_FOUND: 3,
  BAD_REQUEST: 3,
  AUTH: 6,
  TABLE_FULL: 6,
  GAME_STARTED: 6,
  MATCH_OVER: 6,
  NEED_PLAYERS: 6,
  SERVICE_DOWN: 4,
  TIMEOUT: 5,
};

function parseArgs(argv) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq >= 0) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
        continue;
      }
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      pos.push(arg);
    }
  }
  return { flags, pos };
}

function context(flags) {
  const sessionName = String(flags.session || process.env.DOUDIZHU_SESSION || 'default');
  const saved = loadSession(sessionName) || {};
  const url = String(flags.url || process.env.DOUDIZHU_URL || saved.url || DEFAULT_URL).replace(/\/$/, '');
  return {
    sessionName,
    saved,
    url,
    tableId: flags.table || flags.id || saved.tableId || null,
    token: flags.token || saved.token || null,
  };
}

function needTable(ctx) {
  if (!ctx.tableId) {
    throw new ApiError('BAD_REQUEST', '缺少牌桌 ID', '先 dou new 或 dou join <tableId>，或传 --table');
  }
  return ctx.tableId;
}

function needToken(ctx) {
  if (!ctx.token) {
    throw new ApiError('AUTH', '缺少 seat token', '先 dou new / dou join，或传 --token');
  }
  return ctx.token;
}

function output(data, flags) {
  if (flags.pretty) console.log(JSON.stringify(data, null, 2));
  else console.log(JSON.stringify(data));
}

function fail(err) {
  const code = err.code || 'ERROR';
  const payload = {
    ok: false,
    error: { code, message: err.message || String(err) },
  };
  if (err.hint) payload.error.hint = err.hint;
  console.error(JSON.stringify(payload));
  process.exit(EXIT_CODES[code] || 1);
}

function toNumber(value) {
  if (value === undefined || value === true || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

async function run(argv) {
  const { flags, pos } = parseArgs(argv);
  const cmd = pos[0] || 'help';
  const ctx = context(flags);

  switch (cmd) {
    case 'help':
      console.log(HELP);
      return;

    case 'serve': {
      const port = toNumber(flags.port) ?? 7777;
      const host = flags.host || '127.0.0.1';
      const app = await startServer({ port, host, dataDir: flags.data });
      console.log(`Agent 斗地主服务已启动: ${app.url}`);
      console.log(`观战界面: ${app.url}/`);
      console.log('按 Ctrl+C 停止。');
      const stop = () => {
        app.close().then(() => process.exit(0));
      };
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
      return;
    }

    case 'ping': {
      const data = await api(ctx.url, '/api/health');
      output(data, flags);
      return;
    }

    case 'tables': {
      const data = await api(ctx.url, '/api/tables');
      output(data, flags);
      return;
    }

    case 'new': {
      const body = {
        name: flags.name || '牌桌',
        seatName: flags.seat || flags['seat-name'] || 'alice',
        points: toNumber(flags.points),
        farmerStake: toNumber(flags['farmer-stake']),
        landlordStake: toNumber(flags['landlord-stake']),
        seed: toNumber(flags.seed),
      };
      for (const key of Object.keys(body)) if (body[key] === undefined) delete body[key];
      const data = await api(ctx.url, '/api/tables', { method: 'POST', body });
      saveSession(ctx.sessionName, {
        url: ctx.url,
        tableId: data.tableId,
        seat: data.seat,
        token: data.token,
        name: body.seatName,
      });
      output(data, flags);
      return;
    }

    case 'join': {
      const tableId = pos[1] || flags.table;
      if (!tableId) throw new ApiError('BAD_REQUEST', '缺少牌桌 ID', 'dou join <tableId> --name bob');
      const body = { name: flags.name || flags.seat || 'player' };
      const data = await api(ctx.url, `/api/tables/${tableId}/join`, { method: 'POST', body });
      saveSession(ctx.sessionName, {
        url: ctx.url,
        tableId,
        seat: data.seat,
        token: data.token,
        name: body.name,
      });
      output(data, flags);
      return;
    }

    case 'state': {
      const tableId = needTable(ctx);
      const data = await api(ctx.url, `/api/tables/${tableId}/state`, { token: needToken(ctx) });
      output(data, flags);
      return;
    }

    case 'match': {
      const tableId = needTable(ctx);
      const data = await api(ctx.url, `/api/tables/${tableId}/state`, { token: needToken(ctx) });
      output(
        {
          ok: true,
          table: data.table,
          phase: data.phase,
          round: data.round,
          match: data.match,
          roundResult: data.roundResult,
        },
        flags,
      );
      return;
    }

    case 'turn': {
      const tableId = needTable(ctx);
      const token = needToken(ctx);
      if (!flags.wait) {
        const data = await api(ctx.url, `/api/tables/${tableId}/state`, { token });
        output(data, flags);
        if (!data.yourTurn && data.phase !== 'match_over') process.exit(EXIT_CODES.NOT_YOUR_TURN);
        return;
      }
      const seconds = toNumber(flags.timeout) ?? 60;
      const since = toNumber(flags.since) ?? 0;
      const data = await api(
        ctx.url,
        `/api/tables/${tableId}/wait?mode=action&timeout=${Math.round(seconds * 1000)}&since=${since}`,
        { token },
      );
      output(data, flags);
      if (data.timedOut) process.exit(EXIT_CODES.TIMEOUT);
      return;
    }

    case 'legal': {
      const tableId = needTable(ctx);
      const data = await api(ctx.url, `/api/tables/${tableId}/legal`, { token: needToken(ctx) });
      output(data, flags);
      return;
    }

    case 'claim':
    case 'decline':
    case 'pass':
    case 'ready': {
      const tableId = needTable(ctx);
      const data = await api(ctx.url, `/api/tables/${tableId}/${cmd}`, {
        method: 'POST',
        token: needToken(ctx),
        body: {},
      });
      output(data, flags);
      return;
    }

    case 'play': {
      const tableId = needTable(ctx);
      let cards = flags.cards;
      if (cards === undefined) cards = pos.slice(1).join(' ');
      if (!cards || cards === true) {
        throw new ApiError('BAD_REQUEST', '没有给出牌', 'dou play --cards "3S 3H"');
      }
      const data = await api(ctx.url, `/api/tables/${tableId}/play`, {
        method: 'POST',
        token: needToken(ctx),
        body: { cards },
      });
      output(data, flags);
      return;
    }

    case 'watch': {
      const tableId = needTable(ctx);
      const token = needToken(ctx);
      let since = toNumber(flags.since) ?? 0;
      let running = true;
      process.on('SIGINT', () => {
        running = false;
        process.exit(0);
      });
      while (running) {
        let data;
        try {
          data = await api(ctx.url, `/api/tables/${tableId}/events?since=${since}`, { token });
        } catch (err) {
          if (err.code === 'SERVICE_DOWN') {
            await sleep(1000);
            continue;
          }
          throw err;
        }
        for (const event of data.events || []) {
          since = Math.max(since, event.seq);
          console.log(flags.pretty ? JSON.stringify(event, null, 2) : JSON.stringify(event));
        }
        await sleep(400);
      }
      return;
    }

    case 'show': {
      const tableId = needTable(ctx);
      const data = await api(ctx.url, `/api/tables/${tableId}/state`, { token: needToken(ctx) });
      console.log(renderTable(data));
      return;
    }

    case 'rules': {
      if (flags.json) output(RULES_JSON, flags);
      else console.log(RULES_TEXT);
      return;
    }

    case 'mcp': {
      const { runMcp } = await import('./mcp.js');
      await runMcp({ sessionName: ctx.sessionName, url: ctx.url });
      return;
    }

    default:
      console.error(`未知命令: ${cmd}\n`);
      console.log(HELP);
      process.exit(1);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function renderTable(s) {
  const lines = [];
  lines.push(`${s.table.name}  (${s.table.id})  第 ${s.round} 局  ${s.phaseLabel}`);
  lines.push(
    `积分: ${s.seats.map((x) => `${x.name}[${x.seat}] ${x.points}`).join('   ')}`,
  );
  lines.push(s.bottom ? `底牌: ${s.bottom.join(' ')}` : '底牌: ***');
  lines.push('');
  for (const seat of s.seats) {
    const marker = s.currentSeat === seat.seat ? '▶' : ' ';
    const role = seat.role === 'landlord' ? '地主' : seat.role === 'farmer' ? '农民' : '未定';
    const ready = seat.ready ? ' [已准备]' : '';
    lines.push(`${marker} ${seat.name}(${role})  剩 ${seat.cards} 张  积分 ${seat.points}${ready}`);
  }
  lines.push('');
  if (s.lastPlay) {
    lines.push(`上次出牌: ${s.lastPlay.name}  ${s.lastPlay.label}  [${s.lastPlay.cards.join(' ')}]`);
  } else if (s.phase === 'playing') {
    lines.push('上次出牌: 无（自由出牌）');
  }
  if (s.you) {
    lines.push(`我的手牌(${s.you.hand.length}): ${s.you.hand.join(' ')}`);
  }
  if (s.yourTurn) {
    const labels = s.actions.slice(0, 12).map((a) => a.label);
    lines.push(`轮到我：${labels.join(' / ')}${s.actions.length > 12 ? ` ... 共 ${s.actions.length} 项` : ''}`);
  } else if (s.phase === 'playing' || s.phase === 'landlord') {
    const current = s.seats.find((x) => x.seat === s.currentSeat);
    lines.push(`等待 ${current ? current.name : '?'} 行动`);
  }
  return lines.join('\n');
}

const HELP = `Agent 斗地主 CLI

用法: dou <command> [options]

命令:
  serve                         启动服务（默认 127.0.0.1:7777）
  ping                          健康检查
  tables                        列出所有牌桌
  new --name 牌桌 --seat alice   新建牌桌并占座（返回 tableId + token）
  join <tableId> --name bob     加入牌桌空位
  state                         查看我的视角状态
  match                         查看积分榜 / 局数 / 上局结算
  turn [--wait] [--timeout 60]  查看是否轮到我；--wait 长轮询等待
  legal                         列出所有合法出牌
  claim | decline               地主决策：要 / 不要
  play --cards "3S 3H"          出牌
  pass                          不出
  ready                         本局结束，准备下一局
  watch                         实时输出事件流
  show                          人类友好的牌桌视图
  rules [--json]                规则速查
  mcp                           以当前 session 启动 MCP stdio server

通用选项:
  --url <url>                   服务地址（默认 http://127.0.0.1:7777）
  --session <name>              Agent 会话名（token 存在 .agent-doudizhu/<name>.json）
  --table <tableId>             指定牌桌
  --token <token>               直接指定 seat token
  --pretty                      格式化输出

环境变量: DOUDIZHU_URL, DOUDIZHU_SESSION`;

run(process.argv.slice(2)).catch((err) => fail(err));
