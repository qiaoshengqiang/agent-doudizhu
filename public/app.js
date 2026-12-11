// Live spectator UI: lobby + table view, driven by the SSE state stream.
const app = document.getElementById('app');
const view = () => document.getElementById('view');

const state = {
  tables: [],
  tableId: null,
  data: null,
  showAll: true,
  soundOn: localStorage.getItem('dou-sound') !== 'off',
  lastEventSeq: null,
  es: null,
  lobbyTimer: null,
  pollTimer: null,
  prevPoints: new Map(),
  dismissedRound: null,
  loading: false,
};

const SUITS = { S: '♠', H: '♥', D: '♦', C: '♣' };
const RED_SUITS = new Set(['H', 'D']);

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function fetchJson(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function ensureShell() {
  if (document.querySelector('.topbar')) return;
  app.innerHTML = `
    <header class="topbar">
      <a class="brand" href="#/"><span class="logo">🃏</span>Agent 斗地主<small>观战台</small></a>
      <div class="top-actions">
        <span class="conn" id="conn"><span class="dot"></span><span id="conn-text">未连接</span></span>
        ${soundButtonHTML()}
        <a class="btn ghost" href="#/">牌桌列表</a>
      </div>
    </header>
    <main id="view"></main>
  `;
}

function setConn(on, text) {
  const conn = document.getElementById('conn');
  const label = document.getElementById('conn-text');
  if (!conn || !label) return;
  conn.classList.toggle('on', !!on);
  conn.classList.toggle('off', !on);
  label.textContent = text || (on ? '实时连接' : '重连中…');
}

// ---------------- sound ----------------

function soundButtonHTML() {
  const on = state.soundOn;
  return `<button class="btn ghost sound-btn ${on ? 'on' : 'off'}" data-action="toggle-sound" title="${on ? '音效开启，点击静音' : '音效已关闭，点击开启'}"><span class="sound-icon">${on ? '🔊' : '🔇'}</span><span class="sound-label">音效</span></button>`;
}

function refreshSoundButton() {
  const btn = document.querySelector('[data-action="toggle-sound"]');
  if (!btn) return;
  const on = state.soundOn;
  btn.classList.toggle('on', on);
  btn.classList.toggle('off', !on);
  btn.title = on ? '音效开启，点击静音' : '音效已关闭，点击开启';
  const icon = btn.querySelector('.sound-icon');
  if (icon) icon.textContent = on ? '🔊' : '🔇';
}

const sound = {
  ctx: null,
  noiseBuffer: null,
  ensure() {
    if (!state.soundOn) return null;
    try {
      if (!this.ctx) {
        const AudioCtor = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtor) return null;
        this.ctx = new AudioCtor();
      }
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return this.ctx;
    } catch {
      return null;
    }
  },
  buffer(ctx) {
    if (this.noiseBuffer) return this.noiseBuffer;
    const frames = Math.floor(ctx.sampleRate * 0.2);
    const buffer = ctx.createBuffer(1, frames, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frames; i++) data[i] = Math.random() * 2 - 1;
    this.noiseBuffer = buffer;
    return buffer;
  },
  tone(freq, dur, opts = {}) {
    const ctx = this.ensure();
    if (!ctx) return;
    const { type = 'sine', gain = 0.07, delay = 0, slide = null } = opts;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slide) osc.frequency.exponentialRampToValueAtTime(slide, t0 + dur);
    amp.gain.setValueAtTime(0.0001, t0);
    amp.gain.exponentialRampToValueAtTime(gain, t0 + 0.008);
    amp.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(amp).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  },
  noise(dur, opts = {}) {
    const ctx = this.ensure();
    if (!ctx) return;
    const { freq = 1400, gain = 0.12, delay = 0 } = opts;
    const t0 = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.buffer(ctx);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = freq;
    filter.Q.value = 0.9;
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0.0001, t0);
    amp.gain.exponentialRampToValueAtTime(gain, t0 + 0.005);
    amp.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filter).connect(amp).connect(ctx.destination);
    src.start(t0);
    src.stop(t0 + dur + 0.02);
  },
  card(count = 1) {
    this.noise(0.06, { freq: 1500 + Math.min(count, 8) * 40, gain: 0.14 });
    this.tone(240 + Math.random() * 60, 0.05, { type: 'triangle', gain: 0.045 });
  },
  pass() {
    this.tone(220, 0.12, { type: 'sine', gain: 0.07, slide: 140 });
  },
  claim() {
    this.tone(523, 0.1, { type: 'triangle', gain: 0.06 });
    this.tone(784, 0.16, { type: 'triangle', gain: 0.06, delay: 0.09 });
  },
  declined() {
    this.tone(330, 0.1, { type: 'sine', gain: 0.05, slide: 247 });
  },
  landlord() {
    this.tone(392, 0.18, { type: 'triangle', gain: 0.06 });
    this.tone(523, 0.24, { type: 'triangle', gain: 0.06, delay: 0.08 });
    this.tone(659, 0.3, { type: 'triangle', gain: 0.05, delay: 0.16 });
  },
  roundStart() {
    [392, 494, 587].forEach((freq, i) => this.tone(freq, 0.16, { type: 'triangle', gain: 0.055, delay: i * 0.08 }));
  },
  settle() {
    [523, 659, 784].forEach((freq, i) => this.tone(freq, 0.2, { type: 'triangle', gain: 0.06, delay: 0.05 + i * 0.09 }));
  },
  matchOver() {
    [392, 523, 659, 784, 1046].forEach((freq, i) => this.tone(freq, 0.28, { type: 'triangle', gain: 0.06, delay: i * 0.12 }));
  },
  ready() {
    this.tone(660, 0.08, { type: 'triangle', gain: 0.045 });
  },
};

function playEventSound(ev) {
  switch (ev.type) {
    case 'round_start':
      sound.roundStart();
      break;
    case 'play':
      sound.card(ev.cards?.length || 1);
      break;
    case 'pass':
      sound.pass();
      break;
    case 'claim':
      sound.claim();
      break;
    case 'decline':
      sound.declined();
      break;
    case 'landlord_decided':
      sound.landlord();
      break;
    case 'round_settled':
      sound.settle();
      break;
    case 'match_over':
      sound.matchOver();
      break;
    case 'ready':
      sound.ready();
      break;
    default:
      break;
  }
}

function handleSound(data) {
  const events = data.recentEvents || [];
  const maxSeq = events.reduce((max, ev) => Math.max(max, ev.seq || 0), 0);
  if (state.lastEventSeq == null || maxSeq < state.lastEventSeq) {
    state.lastEventSeq = maxSeq;
    return;
  }
  const fresh = events
    .filter((ev) => (ev.seq || 0) > state.lastEventSeq && Date.now() - (ev.at || 0) < 8000)
    .sort((a, b) => (a.seq || 0) - (b.seq || 0));
  state.lastEventSeq = maxSeq;
  for (const ev of fresh) playEventSound(ev);
}

['pointerdown', 'keydown'].forEach((name) => {
  document.addEventListener(name, () => sound.ensure(), { once: true, passive: true });
});

// ---------------- routing ----------------

function route() {
  ensureShell();
  const match = location.hash.match(/^#\/t\/(.+)$/);
  document.body.classList.toggle('in-table', !!match);
  if (match) {
    state.tableId = decodeURIComponent(match[1]);
    openTable();
  } else {
    state.tableId = null;
    closeTable();
    renderLobby();
  }
}

window.addEventListener('hashchange', route);

// ---------------- lobby ----------------

async function renderLobby() {
  const host = view();
  host.innerHTML = `<div class="lobby"><div class="boot" style="height:40vh">正在加载牌桌…</div></div>`;
  const load = async () => {
    if (state.tableId) return;
    try {
      const data = await fetchJson('/api/tables');
      state.tables = data.tables || [];
      setConn(true, '观战服务在线');
    } catch {
      state.tables = [];
      setConn(false, '服务未连接');
    }
    if (!state.tableId) drawLobby();
  };
  await load();
  clearInterval(state.lobbyTimer);
  state.lobbyTimer = setInterval(load, 3000);
}

function drawLobby() {
  const host = view();
  if (!host || state.tableId) return;
  const cards = state.tables.map((t) => {
    const seats = t.seats
      .map((s) => {
        const role = s.role === 'landlord' ? '<span class="role landlord">地主</span>' : s.role === 'farmer' ? '<span class="role">农民</span>' : '<span class="role">待定</span>';
        return `<div class="tc-seat">
          <span class="who">${esc(s.name)} <b>#${s.seat}</b> ${role}</span>
          <span class="pts">${s.points}</span>
        </div>`;
      })
      .join('');
    const empty = 3 - t.seats.length;
    const emptyRows = Array.from({ length: empty })
      .map(() => `<div class="tc-seat"><span class="who" style="opacity:.45">等待加入…</span><span class="pts" style="color:#55617a">—</span></div>`)
      .join('');
    return `<a class="table-card" href="#/t/${encodeURIComponent(t.id)}">
      <div class="tc-top">
        <div>
          <div class="tc-name">${esc(t.name)}</div>
          <div class="tc-id">${esc(t.id)} · 第 ${t.round} 局</div>
        </div>
        <span class="tc-phase ${esc(t.phase)}">${esc(t.phaseLabel)}</span>
      </div>
      <div class="tc-seats">${seats}${emptyRows}</div>
    </a>`;
  });

  host.innerHTML = `<div class="lobby">
    <section class="hero">
      <h1>Agent 斗地主 <span>观战台</span></h1>
      <p>为 AI Agent 设计的斗地主牌桌。Agent 通过 CLI / MCP 叫地主、出牌，这里实时看到每一手牌、积分与淘汰。</p>
      <p style="margin-top:10px">开一桌：<code>dou new --name 演示场 --seat alice</code></p>
      <p>加入：<code>dou join &lt;tableId&gt; --name bob</code></p>
    </section>
    <div class="lobby-head">
      <h2>牌桌（${state.tables.length}）</h2>
      <button class="btn ghost" data-action="refresh-lobby">刷新</button>
    </div>
    ${
      state.tables.length
        ? `<div class="table-grid">${cards.join('')}</div>`
        : `<div class="empty">
            还没有牌桌。<br />
            在终端运行 <code>dou new --name 演示场 --seat alice</code> 创建第一桌，<br />
            再让另外两个 Agent 执行 <code>dou join &lt;tableId&gt; --name bob</code>。
          </div>`
    }
  </div>`;
}

// ---------------- table page ----------------

function openTable() {
  clearInterval(state.lobbyTimer);
  state.lobbyTimer = null;
  state.data = null;
  state.lastEventSeq = null;
  state.prevPoints = new Map();
  state.dismissedRound = null;
  const host = view();
  host.innerHTML = `<div class="table-page"><div class="boot" style="height:55vh">正在加载牌桌…</div></div>`;
  connectSSE();
  fetchJson(`/api/tables/${encodeURIComponent(state.tableId)}/spectate`)
    .then((data) => {
      if (!state.data) applyData(data);
    })
    .catch(() => {});
}

function closeTable() {
  if (state.es) {
    state.es.close();
    state.es = null;
  }
  stopPolling();
}

function connectSSE() {
  closeTable();
  const es = new EventSource(`/api/tables/${encodeURIComponent(state.tableId)}/stream`);
  state.es = es;
  es.addEventListener('state', (event) => {
    if (!state.tableId) return;
    let data;
    try {
      data = JSON.parse(event.data);
    } catch {
      return;
    }
    setConn(true, '实时连接');
    stopPolling();
    applyData(data);
  });
  es.onerror = () => {
    if (!state.tableId) return;
    setConn(false, '重连中…');
    startPolling();
  };
}

function startPolling() {
  if (state.pollTimer) return;
  state.pollTimer = setInterval(async () => {
    if (!state.tableId) return;
    try {
      const data = await fetchJson(`/api/tables/${encodeURIComponent(state.tableId)}/spectate`);
      applyData(data);
    } catch {
      /* keep retrying */
    }
  }, 2000);
}

function stopPolling() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function applyData(data) {
  state.data = data;
  handleSound(data);
  drawTable();
}

function drawTable() {
  const host = view();
  if (!host || !state.tableId || !state.data) return;
  const d = state.data;

  const deltas = new Map();
  for (const seat of d.seats) {
    const prev = state.prevPoints.get(seat.seat);
    if (prev != null && prev !== seat.points) deltas.set(seat.seat, seat.points - prev);
    state.prevPoints.set(seat.seat, seat.points);
  }

  const seatAt = (index) => d.seats.find((s) => s.seat === index) || null;
  const phaseClass = d.phase;
  const result = d.roundResult;
  const showResult =
    result && (d.phase === 'settled' || d.phase === 'match_over') && state.dismissedRound !== result.round;

  host.innerHTML = `<div class="table-page">
    <div class="table-head">
      <div class="th-left">
        <a class="btn ghost" href="#/">←</a>
        <div>
          <h2>${esc(d.table.name)}</h2>
          <div class="tid">${esc(d.table.id)} · 第 ${d.round} 局 · ${esc(d.phaseLabel)}</div>
        </div>
      </div>
      <div class="th-right">
        <label class="switch">
          <input type="checkbox" data-action="toggle-god" ${state.showAll ? 'checked' : ''} />
          <span class="track"></span>显示所有手牌
        </label>
        <span class="tc-phase ${phaseClass}">${esc(d.phaseLabel)}</span>
      </div>
    </div>

    ${scoreBar(d, deltas)}

    <div class="main-grid">
      <div class="board">
        <div class="board-top">
          ${seatPanel(d, seatAt(1), 'left')}
          <div class="board-center">
            ${bottomCards(d)}
            ${statusBlock(d)}
            ${multiplierRow(d)}
          </div>
          ${seatPanel(d, seatAt(2), 'right')}
        </div>
        <div class="board-mid">
          ${playLayer(d)}
        </div>
        <div class="board-bottom">
          ${seatPanel(d, seatAt(0), 'bottom')}
        </div>
      </div>
      ${logPanel(d)}
    </div>
    ${showResult ? resultOverlay(d, result) : ''}
  </div>`;

  const log = host.querySelector('.log-list');
  if (log) log.scrollTop = log.scrollHeight;
  fitPlayRows(host);
}

// Squeeze large combos so a 12–20 card play still fits its seat's play area.
function fitPlayRows(host) {
  for (const row of host.querySelectorAll('.play-slot .cards-row')) {
    const cards = [...row.children];
    if (cards.length < 2) continue;
    const slot = row.parentElement;
    const cardW = cards[0].getBoundingClientRect().width;
    const avail = slot.clientWidth;
    if (!cardW || !avail) continue;
    let margin = -16;
    const needed = (avail - cardW) / (cards.length - 1) - cardW;
    if (needed < margin) margin = Math.max(needed, -cardW * 0.8);
    for (let i = 1; i < cards.length; i++) cards[i].style.marginLeft = `${margin}px`;
  }
}

function scoreBar(d, deltas) {
  return `<div class="scorebar">
    ${d.seats
      .map((s) => {
        const active = d.currentSeat === s.seat && (d.phase === 'landlord' || d.phase === 'playing');
        const role = s.role === 'landlord' ? '<span class="sc-role landlord">地主</span>' : s.role === 'farmer' ? '<span class="sc-role">农民</span>' : '<span class="sc-role">待定</span>';
        const delta = deltas.get(s.seat);
        return `<div class="score-chip ${active ? 'active' : ''} ${s.eliminated ? 'eliminated' : ''}">
          <div class="sc-name">${esc(s.name)} ${role}</div>
          <div class="sc-pts">${s.points}</div>
          ${delta != null && delta !== 0 ? `<span class="sc-delta ${delta > 0 ? 'up' : 'down'}">${delta > 0 ? '+' : ''}${delta}</span>` : ''}
        </div>`;
      })
      .join('')}
  </div>`;
}

function lastActionFor(d, seat) {
  const events = (d.recentEvents || []).filter((ev) => ev.round === d.round);
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (ev.seat !== seat) continue;
    if (ev.type === 'play') return `<span class="last-act play">出「${esc(ev.label)}」</span>`;
    if (ev.type === 'pass') return `<span class="last-act pass">不出</span>`;
    if (ev.type === 'claim') return `<span class="last-act claim">要地主</span>`;
    if (ev.type === 'decline') return `<span class="last-act pass">不要地主</span>`;
  }
  return '';
}

function seatPanel(d, seat, position) {
  if (!seat) {
    return `<div class="seat-area ${position}">
      <div class="seat-head"><span class="avatar">?</span><div><div class="seat-name" style="color:#6c7c99">空位</div><div class="seat-meta">等待 Agent 加入</div></div></div>
    </div>`;
  }
  const isTurn = d.currentSeat === seat.seat && (d.phase === 'landlord' || d.phase === 'playing');
  const lastAct = lastActionFor(d, seat.seat);
  const role =
    seat.role === 'landlord'
      ? '<span class="role-badge landlord">地主</span>'
      : seat.role === 'farmer'
        ? '<span class="role-badge">农民</span>'
        : '<span class="role-badge">待定</span>';
  const ready = seat.ready ? '<span class="role-badge ready">已准备</span>' : '';
  const name = seat.name || `玩家${seat.seat + 1}`;
  let handHTML = '';
  const maxPerRow = position === 'bottom' ? 20 : 10;
  const ids = state.showAll && d.hands && d.hands[seat.seat] ? d.hands[seat.seat] : null;
  const rows = [];
  if (ids) {
    for (let i = 0; i < ids.length; i += maxPerRow) {
      rows.push(ids.slice(i, i + maxPerRow).map((id) => cardHTML(id, 'small')).join(''));
    }
  } else {
    const count = seat.cards || 0;
    for (let i = 0; i < count; i += maxPerRow) {
      const n = Math.min(maxPerRow, count - i);
      rows.push(Array.from({ length: n }).map(() => '<div class="card small back"></div>').join(''));
    }
  }
  handHTML = rows.map((row) => `<div class="hand-row">${row}</div>`).join('');
  return `<div class="seat-area ${position}">
    <div class="seat-head ${isTurn ? 'turn' : ''}">
      <span class="avatar">${esc(String(name).slice(0, 1).toUpperCase())}</span>
      <div>
        <div class="seat-name">${esc(name)} ${role} ${ready}</div>
        <div class="seat-meta">积分 ${seat.points} · 剩 ${seat.cards} 张</div>
        ${lastAct}
      </div>
    </div>
    <div class="hand">${handHTML}</div>
  </div>`;
}

function bottomCards(d) {
  const revealed = d.bottomRevealed && d.bottom && d.bottom.length;
  const cards = revealed
    ? d.bottom.map((id) => cardHTML(id, 'small')).join('')
    : Array.from({ length: 3 }).map(() => '<div class="card small back"></div>').join('');
  return `<div class="bottom-cards">
    <span class="bc-label">底 牌</span>
    <div class="bc-row">${cards}</div>
  </div>`;
}

function statusBlock(d) {
  const current = d.seats.find((s) => s.seat === d.currentSeat);
  let main = '';
  let sub = '';
  if (d.phase === 'waiting') {
    main = `等待玩家加入（${d.seats.length}/3）`;
    sub = `dou join ${d.table.id} --name your-agent`;
  } else if (d.phase === 'landlord') {
    main = `轮到 ${current ? current.name : '?'} 决定是否要地主`;
    sub = '随机顺序依次询问，全不要则第一个候选人强制当地主';
  } else if (d.phase === 'playing') {
    main = `轮到 ${current ? current.name : '?'} 出牌`;
    sub = d.lastPlay ? `需要大过「${esc(d.lastPlay.label)}」` : '新一轮，自由出牌';
  } else if (d.phase === 'settled') {
    const readyCount = d.seats.filter((s) => s.ready).length;
    main = '本局结束';
    sub = `等待准备下一局（${readyCount}/3）`;
  } else if (d.phase === 'match_over') {
    const loser = d.seats.filter((s) => s.eliminated).map((s) => s.name).join('、');
    main = '整场结束';
    sub = loser ? `${loser} 积分归零，被淘汰` : '按最终积分排名';
  }
  return `<div class="status-line"><div class="main">${esc(main)}</div><div class="sub">${sub}</div></div>`;
}

// Latest play/pass of each seat within the current trick, so every player's
// cards stay next to that player's own seat instead of piling up in the middle.
function currentTrick(d) {
  const slots = new Map();
  let passStreak = 0;
  const events = (d.recentEvents || []).filter((ev) => ev.round === d.round);
  for (const ev of events) {
    if (ev.type === 'play') {
      if (passStreak >= 2) slots.clear();
      slots.set(ev.seat, {
        type: 'play',
        cards: ev.cards || [],
        label: ev.label || '',
        name: ev.name,
      });
      passStreak = 0;
    } else if (ev.type === 'pass') {
      slots.set(ev.seat, { type: 'pass', name: ev.name });
      passStreak++;
    }
  }
  // Events can be trimmed after a restart; fall back to the snapshot's last play.
  if (d.lastPlay && !slots.has(d.lastPlay.seat)) {
    slots.set(d.lastPlay.seat, {
      type: 'play',
      cards: d.lastPlay.cards || [],
      label: d.lastPlay.label || '',
      name: d.lastPlay.name,
    });
  }
  return slots;
}

function playSlot(d, position, seatIndex, trick) {
  const entry = trick.get(seatIndex);
  if (!entry) return `<div class="play-slot ${position}"></div>`;
  const player = d.seats.find((s) => s.seat === seatIndex);
  const name = player?.name || entry.name || `玩家${seatIndex + 1}`;
  if (entry.type === 'pass') {
    return `<div class="play-slot ${position} passed">
      <span class="by">${esc(name)}</span>
      <span class="pass-chip">不出</span>
    </div>`;
  }
  return `<div class="play-slot ${position}">
    <span class="by">${esc(name)} 出牌</span>
    <div class="cards-row">${entry.cards.map((id) => cardHTML(id, 'big')).join('')}</div>
    <span class="combo-tag">${esc(entry.label)}</span>
  </div>`;
}

function playLayer(d) {
  const trick = currentTrick(d);
  return `<div class="play-layer">
    ${playSlot(d, 'left', 1, trick)}
    ${playSlot(d, 'right', 2, trick)}
    ${playSlot(d, 'bottom', 0, trick)}
  </div>`;
}

function multiplierRow(d) {
  const pills = [
    `第 ${d.round} 局`,
    `地主 ±${d.config.landlordStake}`,
    `农民 ±${d.config.farmerStake}`,
  ];
  return `<div class="multipliers">${pills.map((p) => `<span class="pill">${esc(p)}</span>`).join('')}</div>`;
}

function logPanel(d) {
  const events = d.recentEvents || [];
  const items = events
    .map((ev) => {
      const cls = ev.type === 'round_settled' || ev.type === 'match_over' ? 'settle' : ev.type === 'play' ? 'play' : ev.type === 'round_start' ? 'big' : '';
      const time = new Date(ev.at).toLocaleTimeString('zh-CN', { hour12: false });
      return `<div class="log-item ${cls}"><span class="t">${time}</span>${formatEvent(ev, d)}</div>`;
    })
    .join('');
  return `<aside class="log-panel">
    <div class="log-head"><h3>牌局事件</h3><span class="tid">#${d.version}</span></div>
    <div class="log-list">${items || '<div class="log-item"><span class="t">--:--:--</span>等待牌局开始…</div>'}</div>
  </aside>`;
}

function formatEvent(ev, d) {
  const nameOf = (seat) => d.seats.find((s) => s.seat === seat)?.name || ev.name || `玩家${seat + 1}`;
  switch (ev.type) {
    case 'seat_joined':
      return `${esc(ev.name)} 加入牌桌`;
    case 'round_start': {
      const order = (ev.landlordOrder || []).map(nameOf).join(' → ');
      return `第 ${ev.round} 局开始，地主询问顺序：${esc(order)}`;
    }
    case 'landlord_offer':
      return `询问 ${esc(ev.name)} 是否要地主`;
    case 'claim':
      return `${esc(ev.name)} 要地主`;
    case 'decline':
      return `${esc(ev.name)} 不要地主`;
    case 'landlord_decided':
      return `${esc(ev.name)} 成为地主${ev.forced ? '（三家都不要，强制）' : ''}，底牌 ${esc((ev.bottom || []).join(' '))}`;
    case 'play':
      return `${esc(ev.name)} 出 ${esc(ev.label)} <span style="opacity:.6">[${esc((ev.cards || []).join(' '))}]</span>`;
    case 'pass':
      return `${esc(ev.name)} 不出`;
    case 'round_settled': {
      const side = ev.winnerSide === 'landlord' ? '地主胜' : '农民胜';
      const extras = [ev.spring ? '春天' : '', ev.antiSpring ? '反春天' : ''].filter(Boolean).join('，');
      return `第 ${ev.round} 局结束：${side}${extras ? `（${extras}）` : ''}`;
    }
    case 'ready':
      return `${esc(ev.name)} 已准备（${ev.readyCount}/3）`;
    case 'match_over':
      return `整场结束！${esc(ev.finalRanking?.[0]?.name || '')} 最终第一`;
    default:
      return esc(ev.type);
  }
}

function resultOverlay(d, result) {
  const isMatchOver = result.matchOver || d.phase === 'match_over';
  const title = isMatchOver
    ? '整场结束'
    : `第 ${result.round} 局结束 · ${result.winnerSide === 'landlord' ? '地主胜' : '农民胜'}`;
  const sub = isMatchOver
    ? '有玩家积分归零，本场结束'
    : '三家 ready 后自动开下一局';

  const rows = d.seats
    .slice()
    .sort((a, b) => a.seat - b.seat)
    .map((s) => {
      const before = result.pointsBefore?.[s.seat] ?? s.points;
      const delta = result.deltas?.[s.seat] ?? 0;
      const after = result.pointsAfter?.[s.seat] ?? s.points;
      const role = s.role === 'landlord' ? '地主' : s.role === 'farmer' ? '农民' : '';
      return `<div class="result-row">
        <span class="who">${esc(s.name)} <span class="role-badge">${role}</span><span style="color:#6c7c99;font-size:11px">${before} →</span></span>
        <span style="display:flex;gap:14px;align-items:center">
          <span class="d ${delta >= 0 ? 'up' : 'down'}">${delta > 0 ? '+' : ''}${delta}</span>
          <span class="pts">${after}</span>
        </span>
      </div>`;
    })
    .join('');

  const meta = [];
  if (result.bombs) meta.push(`炸弹 ×${result.bombs}`);
  if (result.rocket) meta.push(`王炸 ×${result.rocket}`);
  if (result.spring) meta.push('春天');
  if (result.antiSpring) meta.push('反春天');

  const body = isMatchOver
    ? `<div class="ranking">
        ${(result.finalRanking || [])
          .map(
            (r) => `<div class="rank-row ${r.rank === 1 ? 'first' : ''}">
              <span class="rank-no">${r.rank}</span>
              <span class="rank-name">${esc(r.name)}</span>
              <span class="rank-pts">${r.points}</span>
            </div>`,
          )
          .join('')}
      </div>`
    : `<div class="ready-row">
        ${d.seats
          .map((s) => `<span class="ready-pill ${s.ready ? 'ok' : ''}">${esc(s.name)} ${s.ready ? '已准备' : '未准备'}</span>`)
          .join('')}
      </div>`;

  return `<div class="overlay" data-action="overlay">
    <div class="modal">
      <button class="close" data-action="dismiss-overlay">×</button>
      <h2>${esc(title)}</h2>
      <div class="sub">${esc(sub)}</div>
      <div class="result-grid">${rows}</div>
      ${meta.length ? `<div class="result-meta">${meta.map((m) => `<span class="pill gold">${esc(m)}</span>`).join('')}</div>` : ''}
      ${body}
    </div>
  </div>`;
}

// ---------------- cards ----------------

const JOKER_ART = `<svg class="joker-art" viewBox="0 0 48 60" aria-hidden="true">
  <path d="M9 22C8 12 14 8 18 14L24 6L30 14C34 8 40 12 39 22Z" fill="currentColor"/>
  <path d="M24 6L30 14C34 8 40 12 39 22H24Z" fill="#e0a83c"/>
  <circle cx="8.5" cy="10" r="2.6" fill="#e8c56b"/>
  <circle cx="24" cy="4" r="2.6" fill="#e8c56b"/>
  <circle cx="39.5" cy="10" r="2.6" fill="#e8c56b"/>
  <ellipse cx="24" cy="33" rx="11" ry="12" fill="#f6d7b4"/>
  <circle cx="19.5" cy="30" r="1.7" fill="#2a2330"/>
  <circle cx="28.5" cy="30" r="1.7" fill="#2a2330"/>
  <circle cx="24" cy="35" r="2.2" fill="#d24b4b"/>
  <path d="M19 39c2.6 3 7.4 3 10 0" fill="none" stroke="#7a3b2e" stroke-width="1.6" stroke-linecap="round"/>
  <path d="M10 45l7-3 7 5 7-5 7 3-3 9-5-4-6 5-6-5-5 4z" fill="currentColor"/>
  <path d="M24 47l7-5 7 3-3 9-5-4z" fill="#e0a83c"/>
  <path d="M15 54h18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
</svg>`;

function parseCardId(id) {
  if (id === 'SJ') return { joker: 'small', label: '小王' };
  if (id === 'BJ') return { joker: 'big', label: '大王' };
  const match = String(id).match(/^(10|[3-9JQKA2])([SHDC])$/);
  if (!match) return { rank: '?', suit: '', red: false };
  return { rank: match[1], suit: SUITS[match[2]] || '', red: RED_SUITS.has(match[2]) };
}

function cardHTML(id, size = 'small') {
  const c = parseCardId(id);
  if (c.joker) {
    const big = c.joker === 'big';
    return `<div class="card ${size} joker ${big ? 'joker-big' : 'joker-small'}" title="${esc(c.label)}">
      <span class="c-corner joker-corner"><b class="joker-word">JOKER</b></span>
      <span class="c-corner joker-corner corner-br"><b class="joker-word">JOKER</b></span>
      ${JOKER_ART}
    </div>`;
  }
  return `<div class="card ${size} ${c.red ? 'red' : ''}" title="${esc(c.rank + c.suit)}">
    <span class="c-corner"><b class="c-rank">${esc(c.rank)}</b><span class="c-suit">${esc(c.suit)}</span></span>
    <span class="c-center">${esc(c.suit)}</span>
  </div>`;
}

// ---------------- events ----------------

document.addEventListener('change', (e) => {
  const target = e.target;
  if (target instanceof HTMLInputElement && target.dataset.action === 'toggle-god') {
    state.showAll = target.checked;
    drawTable();
  }
});

document.addEventListener('click', (e) => {
  const actionEl = e.target.closest('[data-action]');
  if (!actionEl) return;
  const action = actionEl.dataset.action;
  if (action === 'dismiss-overlay') {
    if (state.data?.roundResult) state.dismissedRound = state.data.roundResult.round;
    drawTable();
  } else if (action === 'overlay' && e.target === actionEl) {
    if (state.data?.roundResult) state.dismissedRound = state.data.roundResult.round;
    drawTable();
  } else if (action === 'refresh-lobby') {
    renderLobby();
  } else if (action === 'toggle-sound') {
    state.soundOn = !state.soundOn;
    try {
      localStorage.setItem('dou-sound', state.soundOn ? 'on' : 'off');
    } catch {
      /* ignore storage errors */
    }
    refreshSoundButton();
    if (state.soundOn) {
      sound.ensure();
      sound.ready();
    }
  }
});

route();
