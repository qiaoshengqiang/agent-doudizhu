// Table / match state machine for 3-player Dou Dizhu.
//
// Phases: waiting -> landlord -> playing -> settled -> (next round) ...
// A match ends as soon as any player's points drop to <= 0.
import { randomBytes, randomUUID } from 'node:crypto';
import { cardById, createDeck, parseCards, sortCards } from './cards.js';
import { beats, enumerateMoves, parseCombo } from './rules.js';
import { mulberry32, randomSeed, shuffleInPlace } from './rng.js';

export class GameError extends Error {
  constructor(code, message, hint) {
    super(message);
    this.code = code;
    this.hint = hint;
  }
}

function newTableId() {
  return `t_${randomBytes(4).toString('hex')}`;
}

const PHASE_LABEL = {
  waiting: '等待玩家',
  landlord: '地主决策',
  playing: '出牌中',
  settled: '本局结算',
  match_over: '整场结束',
};

export class Game {
  constructor(opts = {}) {
    this.id = opts.id || newTableId();
    this.name = opts.name || '牌桌';
    this.config = {
      startPoints: opts.startPoints ?? 300,
      farmerStake: opts.farmerStake ?? 10,
      landlordStake: opts.landlordStake ?? 20,
    };
    this.seed = opts.seed ?? randomSeed();
    this.rng = mulberry32(this.seed);
    this.createdAt = Date.now();
    this.updatedAt = Date.now();

    this.seats = []; // { seat, name, token, points }
    this.phase = 'waiting';
    this.round = 0;
    this.pointsAtRoundStart = [];
    this.bottom = [];
    this.bottomRevealed = false;
    this.hands = [[], [], []];
    this.landlordSeat = null;
    this.order = [];
    this.candidatePos = 0;
    this.currentSeat = null;
    this.lastPlay = null;
    this.turnSeq = 0;
    this.version = 0;
    this.readySeats = new Set();
    this.roundStats = null;
    this.roundResult = null;
    this.matchOver = false;
    this.eventSeq = 0;
    this.recentEvents = [];

    this.onEvent = null;
    this.onChange = null;
  }

  // ---------- persistence ----------

  toSnapshot() {
    return {
      v: 1,
      id: this.id,
      name: this.name,
      config: this.config,
      seed: this.seed,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
      seats: this.seats.map((s) => ({ ...s })),
      phase: this.phase,
      round: this.round,
      pointsAtRoundStart: [...this.pointsAtRoundStart],
      bottom: this.bottom.map((c) => c.id),
      bottomRevealed: this.bottomRevealed,
      hands: this.hands.map((h) => h.map((c) => c.id)),
      landlordSeat: this.landlordSeat,
      order: [...this.order],
      candidatePos: this.candidatePos,
      currentSeat: this.currentSeat,
      lastPlay: this.lastPlay
        ? { seat: this.lastPlay.seat, cards: [...this.lastPlay.cards], combo: { ...this.lastPlay.combo } }
        : null,
      turnSeq: this.turnSeq,
      version: this.version,
      ready: [...this.readySeats],
      roundStats: this.roundStats ? JSON.parse(JSON.stringify(this.roundStats)) : null,
      roundResult: this.roundResult ? JSON.parse(JSON.stringify(this.roundResult)) : null,
      matchOver: this.matchOver,
      eventSeq: this.eventSeq,
      recentEvents: this.recentEvents.slice(-200),
    };
  }

  static fromSnapshot(snap) {
    const game = new Game({
      id: snap.id,
      name: snap.name,
      config: snap.config,
      seed: snap.seed,
    });
    game.createdAt = snap.createdAt;
    game.updatedAt = snap.updatedAt;
    game.seats = snap.seats.map((s) => ({ ...s }));
    game.phase = snap.phase;
    game.round = snap.round;
    game.pointsAtRoundStart = [...(snap.pointsAtRoundStart || [])];
    game.bottom = (snap.bottom || []).map((id) => cardById(id));
    game.bottomRevealed = !!snap.bottomRevealed;
    game.hands = (snap.hands || [[], [], []]).map((ids) => ids.map((id) => cardById(id)));
    game.landlordSeat = snap.landlordSeat;
    game.order = [...(snap.order || [])];
    game.candidatePos = snap.candidatePos ?? 0;
    game.currentSeat = snap.currentSeat;
    game.lastPlay = snap.lastPlay
      ? { seat: snap.lastPlay.seat, cards: [...snap.lastPlay.cards], combo: { ...snap.lastPlay.combo } }
      : null;
    game.turnSeq = snap.turnSeq;
    game.version = snap.version;
    game.ready = new Set(snap.ready || []);
    game.roundStats = snap.roundStats || null;
    game.roundResult = snap.roundResult || null;
    game.matchOver = !!snap.matchOver;
    game.eventSeq = snap.eventSeq || 0;
    game.recentEvents = snap.recentEvents || [];
    return game;
  }

  // ---------- hooks ----------

  touch() {
    this.version += 1;
    this.updatedAt = Date.now();
    if (this.onChange) this.onChange(this);
  }

  emit(type, data = {}) {
    const event = {
      seq: ++this.eventSeq,
      at: Date.now(),
      type,
      round: this.round,
      ...data,
    };
    this.recentEvents.push(event);
    if (this.recentEvents.length > 500) this.recentEvents.splice(0, this.recentEvents.length - 500);
    if (this.onEvent) this.onEvent(event);
    return event;
  }

  // ---------- helpers ----------

  get phaseLabel() {
    return PHASE_LABEL[this.phase] || this.phase;
  }

  seatByToken(token) {
    if (!token) return null;
    const seat = this.seats.find((s) => s.token === token);
    return seat ? seat.seat : null;
  }

  seatInfo(seat) {
    return this.seats.find((s) => s.seat === seat) || null;
  }

  nextInOrder() {
    return this.order[this.candidatePos] ?? null;
  }

  // ---------- lifecycle ----------

  join(name) {
    if (this.seats.length >= 3) throw new GameError('TABLE_FULL', '牌桌已满（3 个座位）', '换一张牌桌或在3人桌等待');
    if (this.phase !== 'waiting') throw new GameError('GAME_STARTED', '牌局已经开始，无法加入', '等待下一场或新建牌桌');

    const seat = this.seats.length;
    const record = {
      seat,
      name: name && String(name).trim() ? String(name).trim() : `玩家${seat + 1}`,
      token: randomUUID(),
      points: this.config.startPoints,
    };
    this.seats.push(record);
    this.emit('seat_joined', { seat, name: record.name, points: record.points });

    if (this.seats.length === 3) {
      this.startRound();
    } else {
      this.touch();
    }
    return { seat, token: record.token };
  }

  startRound() {
    if (this.seats.length !== 3) throw new GameError('NEED_PLAYERS', '需要 3 名玩家才能开局', '等待其他 Agent 加入');
    this.round += 1;
    this.phase = 'landlord';
    this.bottomRevealed = false;
    this.landlordSeat = null;
    this.lastPlay = null;
    this.roundResult = null;
    this.readySeats = new Set();
    this.currentSeat = null;
    this.roundStats = { bombs: 0, rocket: 0, plays: [0, 0, 0] };
    this.pointsAtRoundStart = this.seats.map((s) => s.points);

    const deck = shuffleInPlace(createDeck(), this.rng);
    this.hands = [[], [], []];
    for (let i = 0; i < 51; i++) this.hands[i % 3].push(deck[i]);
    this.bottom = deck.slice(51);
    this.hands = this.hands.map((hand) => sortCards(hand));
    this.bottom = sortCards(this.bottom);

    this.order = shuffleInPlace([0, 1, 2], this.rng);
    this.candidatePos = 0;
    this.currentSeat = this.order[0];
    this.turnSeq += 1;

    this.emit('round_start', {
      round: this.round,
      landlordOrder: [...this.order],
      points: this.seats.map((s) => ({ seat: s.seat, points: s.points })),
    });
    this.emit('landlord_offer', { seat: this.currentSeat, name: this.seatInfo(this.currentSeat)?.name });
    this.touch();
  }

  claim(seat) {
    if (this.phase !== 'landlord') throw new GameError('WRONG_PHASE', '当前不在地主决策阶段', '查看 dou state 获取当前阶段');
    if (this.currentSeat !== seat) throw new GameError('NOT_YOUR_TURN', '还没轮到你表态', '使用 dou turn --wait 等待');
    const info = this.seatInfo(seat);
    this.landlordSeat = seat;
    this.bottomRevealed = true;
    this.hands[seat] = sortCards([...this.hands[seat], ...this.bottom]);
    this.phase = 'playing';
    this.currentSeat = seat;
    this.lastPlay = null;
    this.turnSeq += 1;
    this.emit('claim', { seat, name: info?.name, round: this.round });
    this.emit('landlord_decided', {
      seat,
      name: info?.name,
      forced: false,
      bottom: this.bottom.map((c) => c.id),
    });
    this.touch();
  }

  decline(seat) {
    if (this.phase !== 'landlord') throw new GameError('WRONG_PHASE', '当前不在地主决策阶段', '查看 dou state 获取当前阶段');
    if (this.currentSeat !== seat) throw new GameError('NOT_YOUR_TURN', '还没轮到你表态', '使用 dou turn --wait 等待');
    const info = this.seatInfo(seat);
    this.emit('decline', { seat, name: info?.name, round: this.round });
    this.candidatePos += 1;

    if (this.candidatePos >= 3) {
      const forcedSeat = this.order[0];
      const forcedInfo = this.seatInfo(forcedSeat);
      this.landlordSeat = forcedSeat;
      this.bottomRevealed = true;
      this.hands[forcedSeat] = sortCards([...this.hands[forcedSeat], ...this.bottom]);
      this.phase = 'playing';
      this.currentSeat = forcedSeat;
      this.lastPlay = null;
      this.turnSeq += 1;
      this.emit('landlord_decided', {
        seat: forcedSeat,
        name: forcedInfo?.name,
        forced: true,
        bottom: this.bottom.map((c) => c.id),
      });
    } else {
      this.currentSeat = this.order[this.candidatePos];
      this.turnSeq += 1;
      this.emit('landlord_offer', {
        seat: this.currentSeat,
        name: this.seatInfo(this.currentSeat)?.name,
      });
    }
    this.touch();
  }

  // ---------- play ----------

  play(seat, inputCards) {
    if (this.phase !== 'playing') throw new GameError('WRONG_PHASE', '当前不在出牌阶段', '查看 dou state 获取当前阶段');
    if (this.currentSeat !== seat) throw new GameError('NOT_YOUR_TURN', '还没轮到你出牌', '使用 dou turn --wait 等待');

    let requested;
    try {
      requested = parseCards(inputCards);
    } catch (err) {
      throw new GameError('ILLEGAL_MOVE', err.message, '牌号示例: 3S 10H JD AS 2C SJ BJ');
    }
    if (requested.length === 0) throw new GameError('ILLEGAL_MOVE', '没有给出牌', '使用 --cards "3S 3H"');

    const handMap = new Map(this.hands[seat].map((c) => [c.id, c]));
    const cards = requested.map((c) => handMap.get(c.id));
    if (cards.some((c) => !c)) {
      const missing = requested.filter((c) => !handMap.has(c.id)).map((c) => c.id);
      throw new GameError('ILLEGAL_MOVE', `手牌中没有: ${missing.join(' ')}`, '用 dou state 查看自己的手牌');
    }

    const combo = parseCombo(cards);
    if (!combo) throw new GameError('ILLEGAL_MOVE', '不是合法牌型', '用 dou legal 查看所有合法出牌');

    if (this.lastPlay && !beats(combo, this.lastPlay.combo)) {
      throw new GameError(
        'ILLEGAL_MOVE',
        `管不上：需要大过「${this.lastPlay.combo.label}」`,
        '用 dou legal 查看能压过的牌，或 pass',
      );
    }

    const used = new Set(cards.map((c) => c.id));
    this.hands[seat] = this.hands[seat].filter((c) => !used.has(c.id));
    this.roundStats.plays[seat] += 1;
    if (combo.type === 'bomb') this.roundStats.bombs += 1;
    if (combo.type === 'rocket') this.roundStats.rocket += 1;

    const info = this.seatInfo(seat);
    this.lastPlay = { seat, cards: cards.map((c) => c.id), combo };
    this.turnSeq += 1;
    this.emit('play', {
      seat,
      name: info?.name,
      round: this.round,
      cards: cards.map((c) => c.id),
      label: combo.label,
      combo: { type: combo.type, rank: combo.rank, chain: combo.chain, size: combo.size },
      remaining: this.hands[seat].length,
    });

    if (this.hands[seat].length === 0) {
      this.settleRound(seat);
      return;
    }

    this.advanceTurn(seat);
    this.touch();
  }

  pass(seat) {
    if (this.phase !== 'playing') throw new GameError('WRONG_PHASE', '当前不在出牌阶段', '查看 dou state 获取当前阶段');
    if (this.currentSeat !== seat) throw new GameError('NOT_YOUR_TURN', '还没轮到你', '使用 dou turn --wait 等待');
    if (!this.lastPlay) throw new GameError('ILLEGAL_MOVE', '你是首家，必须出牌', '用 dou legal 查看可出的牌');

    const info = this.seatInfo(seat);
    this.emit('pass', { seat, name: info?.name, round: this.round });
    this.turnSeq += 1;
    this.advanceTurn(seat);
    this.touch();
  }

  advanceTurn(fromSeat) {
    const next = (fromSeat + 1) % 3;
    if (this.lastPlay && this.lastPlay.seat === next) {
      // everyone else passed: next player leads freely
      this.lastPlay = null;
    }
    this.currentSeat = next;
  }

  settleRound(winnerSeat) {
    const landlordWon = winnerSeat === this.landlordSeat;
    const winnerSide = landlordWon ? 'landlord' : 'farmers';
    const deltas = [];
    for (const s of this.seats) {
      let delta;
      if (s.seat === this.landlordSeat) {
        delta = landlordWon ? this.config.landlordStake : -this.config.landlordStake;
      } else {
        delta = landlordWon ? -this.config.farmerStake : this.config.farmerStake;
      }
      s.points += delta;
      deltas.push(delta);
    }

    const plays = this.roundStats.plays;
    const spring = landlordWon && plays.every((n, i) => i === this.landlordSeat || n === 0);
    const antiSpring = !landlordWon && plays[this.landlordSeat] === 1;
    const eliminated = this.seats.filter((s) => s.points <= 0).map((s) => s.seat);
    const matchOver = eliminated.length > 0;

    const result = {
      round: this.round,
      winnerSide,
      winnerSeats: this.seats.filter((s) => (landlordWon ? s.seat === this.landlordSeat : s.seat !== this.landlordSeat)).map((s) => s.seat),
      landlordSeat: this.landlordSeat,
      pointsBefore: [...this.pointsAtRoundStart],
      deltas,
      pointsAfter: this.seats.map((s) => s.points),
      bombs: this.roundStats.bombs,
      rocket: this.roundStats.rocket,
      spring,
      antiSpring,
      eliminated,
      matchOver,
    };

    if (matchOver) {
      result.finalRanking = [...this.seats]
        .sort((a, b) => b.points - a.points)
        .map((s) => ({
          seat: s.seat,
          name: s.name,
          points: s.points,
          rank: 1 + this.seats.filter((x) => x.points > s.points).length,
        }));
    }

    this.phase = matchOver ? 'match_over' : 'settled';
    this.matchOver = matchOver;
    this.currentSeat = null;
    this.roundResult = result;
    this.readySeats = new Set();
    this.turnSeq += 1;

    this.emit('round_settled', {
      ...result,
      names: this.seats.map((s) => ({ seat: s.seat, name: s.name, points: s.points })),
    });
    if (matchOver) this.emit('match_over', { finalRanking: result.finalRanking });
    this.touch();
  }

  ready(seat) {
    if (this.phase !== 'settled') {
      throw new GameError('WRONG_PHASE', '当前不在结算阶段', '等待本局结束');
    }
    if (this.matchOver) throw new GameError('MATCH_OVER', '整场已经结束', '新建牌桌再开一场');
    if (this.readySeats.has(seat)) throw new GameError('ALREADY_READY', '你已经准备好了', '等待其他玩家');
    const info = this.seatInfo(seat);
    this.readySeats.add(seat);
    this.emit('ready', { seat, name: info?.name, readyCount: this.readySeats.size });
    if (this.readySeats.size === 3) {
      this.startRound();
    } else {
      this.touch();
    }
  }

  // ---------- views ----------

  isActionable(seat) {
    if (this.matchOver) return true;
    if (this.phase === 'landlord') return this.currentSeat === seat;
    if (this.phase === 'playing') return this.currentSeat === seat;
    if (this.phase === 'settled') return !this.readySeats.has(seat);
    return false;
  }

  actionsFor(seat) {
    if (this.phase === 'landlord' && this.currentSeat === seat) {
      return [
        { type: 'claim', label: '要地主' },
        { type: 'decline', label: '不要地主' },
      ];
    }
    if (this.phase === 'playing' && this.currentSeat === seat) {
      const moves = enumerateMoves(this.hands[seat], this.lastPlay ? this.lastPlay.combo : null);
      const actions = moves.map((m) => ({
        type: 'play',
        cards: m.cards.map((c) => c.id),
        label: m.combo.label,
        combo: { type: m.combo.type, rank: m.combo.rank, chain: m.combo.chain, size: m.combo.size },
      }));
      if (this.lastPlay) actions.push({ type: 'pass', label: '不出' });
      return actions;
    }
    if (this.phase === 'settled' && !this.readySeats.has(seat)) {
      return [{ type: 'ready', label: '准备下一局' }];
    }
    return [];
  }

  serializedLastPlay() {
    if (!this.lastPlay) return null;
    return {
      seat: this.lastPlay.seat,
      name: this.seatInfo(this.lastPlay.seat)?.name,
      cards: [...this.lastPlay.cards],
      label: this.lastPlay.combo.label,
      combo: { ...this.lastPlay.combo },
    };
  }

  matchView() {
    return {
      status: this.matchOver ? 'finished' : 'playing',
      round: this.round,
      startPoints: this.config.startPoints,
      farmerStake: this.config.farmerStake,
      landlordStake: this.config.landlordStake,
      seats: this.seats.map((s) => ({
        seat: s.seat,
        name: s.name,
        points: s.points,
        eliminated: this.matchOver && s.points <= 0,
      })),
    };
  }

  seatState(seat) {
    const info = this.seatInfo(seat);
    const yourTurn =
      (this.phase === 'landlord' || this.phase === 'playing') && this.currentSeat === seat
        ? true
        : this.phase === 'settled' && !this.readySeats.has(seat);
    const following = this.phase === 'playing' && this.currentSeat === seat && this.lastPlay;
    return {
      ok: true,
      table: { id: this.id, name: this.name },
      phase: this.phase,
      phaseLabel: this.phaseLabel,
      round: this.round,
      config: this.config,
      match: this.matchView(),
      you: info
        ? {
            seat: info.seat,
            name: info.name,
            points: info.points,
            hand: this.hands[info.seat].map((c) => c.id),
            ready: this.readySeats.has(info.seat),
          }
        : null,
      seats: this.seats.map((s) => ({
        seat: s.seat,
        name: s.name,
        points: s.points,
        cards: this.hands[s.seat]?.length ?? 0,
        role:
          this.landlordSeat == null
            ? 'unknown'
            : s.seat === this.landlordSeat
              ? 'landlord'
              : 'farmer',
        ready: this.readySeats.has(s.seat),
      })),
      bottom: this.bottomRevealed ? this.bottom.map((c) => c.id) : null,
      bottomCount: this.bottom.length,
      landlordSeat: this.landlordSeat,
      currentSeat: this.currentSeat,
      yourTurn,
      lastPlay: this.serializedLastPlay(),
      mustBeat: following ? { label: this.lastPlay.combo.label, ...this.lastPlay.combo } : null,
      actions: this.actionsFor(seat),
      version: this.version,
      turnSeq: this.turnSeq,
      roundResult: this.roundResult,
    };
  }

  spectate(showEvents = true) {
    return {
      ok: true,
      table: { id: this.id, name: this.name },
      phase: this.phase,
      phaseLabel: this.phaseLabel,
      round: this.round,
      config: this.config,
      seats: this.seats.map((s) => ({
        seat: s.seat,
        name: s.name,
        points: s.points,
        role:
          this.landlordSeat == null
            ? 'unknown'
            : s.seat === this.landlordSeat
              ? 'landlord'
              : 'farmer',
        cards: this.hands[s.seat]?.length ?? 0,
        ready: this.readySeats.has(s.seat),
        eliminated: this.matchOver && s.points <= 0,
      })),
      hands: this.hands.map((h) => h.map((c) => c.id)),
      bottom: this.bottom.map((c) => c.id),
      bottomRevealed: this.bottomRevealed,
      landlordSeat: this.landlordSeat,
      currentSeat: this.currentSeat,
      lastPlay: this.serializedLastPlay(),
      match: this.matchView(),
      roundResult: this.roundResult,
      matchOver: this.matchOver,
      recentEvents: showEvents ? this.recentEvents.slice(-80) : [],
      version: this.version,
      turnSeq: this.turnSeq,
    };
  }

  summary() {
    return {
      id: this.id,
      name: this.name,
      phase: this.phase,
      phaseLabel: this.phaseLabel,
      round: this.round,
      seats: this.seats.map((s) => ({
        seat: s.seat,
        name: s.name,
        points: s.points,
        role:
          this.landlordSeat == null
            ? 'unknown'
            : s.seat === this.landlordSeat
              ? 'landlord'
              : 'farmer',
      })),
      currentSeat: this.currentSeat,
      matchOver: this.matchOver,
      updatedAt: this.updatedAt,
    };
  }
}
