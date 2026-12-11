// HTTP API + SSE spectator stream + snapshot persistence.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Game, GameError } from './engine/game.js';
import { enumerateMoves, recommendedMove } from './engine/rules.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const DEFAULT_DATA_DIR = path.resolve(__dirname, '../data');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type, x-seat-token',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
  });
  res.end(body);
}

function statusFor(code) {
  if (code === 'AUTH') return 401;
  if (code === 'NOT_FOUND') return 404;
  if (['TABLE_FULL', 'GAME_STARTED', 'MATCH_OVER', 'NEED_PLAYERS'].includes(code)) return 409;
  return 400;
}

function phaseOf(table) {
  return table ? table.phase : 'waiting';
}

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1_000_000) throw new GameError('BAD_REQUEST', '请求体过大');
  }
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new GameError('BAD_REQUEST', '请求体不是合法 JSON');
  }
}

function tokenOf(req, url) {
  const header = req.headers['x-seat-token'];
  if (typeof header === 'string' && header) return header;
  const q = url.searchParams.get('token');
  return q || null;
}

export async function startServer(opts = {}) {
  const host = opts.host || '127.0.0.1';
  const dataDir = path.resolve(opts.dataDir || DEFAULT_DATA_DIR);
  const tablesDir = path.join(dataDir, 'tables');
  fs.mkdirSync(tablesDir, { recursive: true });

  const tables = new Map();
  const sseClients = new Map(); // tableId -> Set<res>
  const waiters = new Map(); // tableId -> Set<waiter>

  function eventsPath(id) {
    return path.join(tablesDir, `${id}.events.jsonl`);
  }

  function snapshotPath(id) {
    return path.join(tablesDir, `${id}.json`);
  }

  function saveTable(game) {
    const file = snapshotPath(game.id);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(game.toSnapshot()));
    fs.renameSync(tmp, file);
  }

  function attach(game) {
    game.onEvent = (event) => {
      try {
        fs.appendFileSync(eventsPath(game.id), `${JSON.stringify(event)}\n`);
      } catch {
        /* ignore log failures */
      }
    };
    game.onChange = () => {
      try {
        saveTable(game);
      } catch {
        /* ignore snapshot failures */
      }
      broadcast(game);
      pump(game);
    };
  }

  function broadcast(game) {
    const clients = sseClients.get(game.id);
    if (!clients || clients.size === 0) return;
    const payload = `event: state\ndata: ${JSON.stringify(game.spectate())}\n\n`;
    for (const res of [...clients]) {
      try {
        res.write(payload);
      } catch {
        clients.delete(res);
      }
    }
  }

  function pump(game) {
    const set = waiters.get(game.id);
    if (!set || set.size === 0) return;
    for (const waiter of [...set]) {
      let ready = false;
      try {
        ready = waiter.check();
      } catch {
        ready = true;
      }
      if (ready) waiter.finish(false);
    }
  }

  // ---------- load persisted tables ----------
  try {
    for (const file of fs.readdirSync(tablesDir)) {
      if (!file.endsWith('.json')) continue;
      try {
        const snap = JSON.parse(fs.readFileSync(path.join(tablesDir, file), 'utf8'));
        const game = Game.fromSnapshot(snap);
        attach(game);
        tables.set(game.id, game);
      } catch {
        /* skip corrupt snapshot */
      }
    }
  } catch {
    /* no data dir yet */
  }

  function getTable(id) {
    const table = tables.get(id);
    if (!table) throw new GameError('NOT_FOUND', `牌桌不存在: ${id}`, '用 dou tables 查看所有牌桌');
    return table;
  }

  function auth(table, req, url) {
    const token = tokenOf(req, url);
    if (!token) throw new GameError('AUTH', '缺少 seat token', '使用 dou new/join 获取 token，或传 --token');
    const seat = table.seatByToken(token);
    if (seat == null) throw new GameError('AUTH', 'seat token 无效', '检查 --session 是否正确');
    return seat;
  }

  function moveView(move) {
    return {
      type: 'play',
      cards: move.cards.map((c) => c.id),
      label: move.combo.label,
      combo: {
        type: move.combo.type,
        rank: move.combo.rank,
        chain: move.combo.chain,
        size: move.combo.size,
      },
    };
  }

  async function handleApi(req, res, url) {
    const { pathname } = url;

    if (pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, service: 'agent-doudizhu', tables: tables.size, now: Date.now() });
    }

    if (pathname === '/api/tables' && req.method === 'GET') {
      const list = [...tables.values()].map((t) => t.summary()).sort((a, b) => b.updatedAt - a.updatedAt);
      return sendJson(res, 200, { ok: true, tables: list });
    }

    if (pathname === '/api/tables' && req.method === 'POST') {
      const body = await readBody(req);
      const game = new Game({
        name: body.name,
        startPoints: body.points,
        farmerStake: body.farmerStake,
        landlordStake: body.landlordStake,
        seed: body.seed != null ? Number(body.seed) : undefined,
      });
      attach(game);
      tables.set(game.id, game);
      const { seat, token } = game.join(body.seatName || 'alice');
      return sendJson(res, 200, {
        ok: true,
        tableId: game.id,
        seat,
        token,
        state: game.seatState(seat),
      });
    }

    const match = pathname.match(/^\/api\/tables\/([^/]+)(?:\/([a-z]+))?$/);
    if (!match) throw new GameError('NOT_FOUND', `未知接口: ${pathname}`);

    const table = getTable(match[1]);
    const action = match[2] || '';

    if (req.method === 'GET') {
      switch (action) {
        case 'state': {
          const seat = auth(table, req, url);
          return sendJson(res, 200, table.seatState(seat));
        }
        case 'spectate':
          return sendJson(res, 200, table.spectate());
        case 'legal': {
          const seat = auth(table, req, url);
          const lastCombo = table.lastPlay ? table.lastPlay.combo : null;
          const hand = table.hands[seat] || [];
          const moves = enumerateMoves(hand, lastCombo);
          const best = recommendedMove(moves);
          return sendJson(res, 200, {
            ok: true,
            phase: table.phase,
            yourTurn: table.isActionable(seat) && (table.phase === 'playing'),
            hand: hand.map((c) => c.id),
            lastPlay: table.serializedLastPlay(),
            mustBeat: lastCombo ? { ...lastCombo } : null,
            moves: moves.map(moveView),
            recommended: best ? moveView(best) : null,
            passAllowed: !!lastCombo,
          });
        }
        case 'events': {
          auth(table, req, url);
          const since = Number(url.searchParams.get('since') || 0);
          return sendJson(res, 200, {
            ok: true,
            events: table.recentEvents.filter((e) => e.seq > since),
            version: table.version,
          });
        }
        case 'wait': {
          const seat = auth(table, req, url);
          const mode = url.searchParams.get('mode') || 'action';
          const since = Number(url.searchParams.get('since') || 0);
          const timeout = Math.max(1000, Math.min(300000, Number(url.searchParams.get('timeout') || 60000)));
          const check =
            mode === 'event'
              ? () => table.version > since
              : () => table.isActionable(seat) || table.matchOver;
          if (check()) {
            return sendJson(res, 200, { ...table.seatState(seat), timedOut: false });
          }
          const waiter = {
            res,
            seat,
            check,
            done: false,
            finish(timedOut) {
              if (waiter.done) return;
              waiter.done = true;
              clearTimeout(waiter.timer);
              const set = waiters.get(table.id);
              if (set) set.delete(waiter);
              if (!res.writableEnded) {
                sendJson(res, 200, { ...table.seatState(seat), timedOut });
              }
            },
          };
          if (!waiters.has(table.id)) waiters.set(table.id, new Set());
          waiters.get(table.id).add(waiter);
          waiter.timer = setTimeout(() => waiter.finish(true), timeout);
          res.on('close', () => {
            waiter.done = true;
            clearTimeout(waiter.timer);
            const set = waiters.get(table.id);
            if (set) set.delete(waiter);
          });
          return undefined;
        }
        case 'stream': {
          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
            'access-control-allow-origin': '*',
          });
          res.write(`retry: 2000\n\n`);
          res.write(`event: state\ndata: ${JSON.stringify(table.spectate())}\n\n`);
          if (!sseClients.has(table.id)) sseClients.set(table.id, new Set());
          sseClients.get(table.id).add(res);
          req.on('close', () => {
            const set = sseClients.get(table.id);
            if (set) set.delete(res);
          });
          return undefined;
        }
        default:
          throw new GameError('NOT_FOUND', `未知 GET 接口: ${action || pathname}`);
      }
    }

    if (req.method === 'POST') {
      switch (action) {
        case 'join': {
          const body = await readBody(req);
          const { seat, token } = table.join(body.name);
          return sendJson(res, 200, {
            ok: true,
            tableId: table.id,
            seat,
            token,
            state: table.seatState(seat),
          });
        }
        case 'claim': {
          const seat = auth(table, req, url);
          table.claim(seat);
          return sendJson(res, 200, table.seatState(seat));
        }
        case 'decline': {
          const seat = auth(table, req, url);
          table.decline(seat);
          return sendJson(res, 200, table.seatState(seat));
        }
        case 'play': {
          const seat = auth(table, req, url);
          const body = await readBody(req);
          table.play(seat, body.cards);
          return sendJson(res, 200, table.seatState(seat));
        }
        case 'pass': {
          const seat = auth(table, req, url);
          table.pass(seat);
          return sendJson(res, 200, table.seatState(seat));
        }
        case 'ready': {
          const seat = auth(table, req, url);
          table.ready(seat);
          return sendJson(res, 200, table.seatState(seat));
        }
        default:
          throw new GameError('NOT_FOUND', `未知 POST 接口: ${action || pathname}`);
      }
    }

    throw new GameError('BAD_REQUEST', `不支持的请求方法: ${req.method}`);
  }

  function serveStatic(req, res, url) {
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/') pathname = '/index.html';
    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      return res.end();
    }
    const file = path.normalize(path.join(PUBLIC_DIR, pathname));
    if (!file.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      return res.end('forbidden');
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        return res.end('Not found');
      }
      const ext = path.extname(file);
      res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream' });
      res.end(data);
    });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': 'content-type, x-seat-token',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
      });
      return res.end();
    }
    if (url.pathname.startsWith('/api/')) {
      try {
        await handleApi(req, res, url);
      } catch (err) {
        if (res.writableEnded) return;
        if (err instanceof GameError) {
          return sendJson(res, statusFor(err.code), {
            ok: false,
            error: { code: err.code, message: err.message, hint: err.hint },
          });
        }
        console.error('[server]', err);
        return sendJson(res, 500, {
          ok: false,
          error: { code: 'INTERNAL', message: err.message || '服务内部错误' },
        });
      }
      return undefined;
    }
    return serveStatic(req, res, url);
  });

  const heartbeat = setInterval(() => {
    for (const set of sseClients.values()) {
      for (const res of set) {
        try {
          res.write(': ping\n\n');
        } catch {
          set.delete(res);
        }
      }
    }
  }, 25000);
  heartbeat.unref?.();

  const port = opts.port ?? 7777;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const actualPort = server.address().port;
  const url = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${actualPort}`;

  return {
    server,
    url,
    port: actualPort,
    host,
    phase: phaseOf,
    close: () =>
      new Promise((resolve) => {
        clearInterval(heartbeat);
        server.close(() => resolve());
      }),
  };
}
