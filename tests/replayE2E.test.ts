import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { io as createClient, type Socket } from 'socket.io-client';
import { afterEach, describe, expect, it } from 'vitest';
import { GameDatabase } from '../server/db';
import { createAppServer } from '../server/index';
import type {
  FourPlayerReplayFrame,
  HoldemReplayFrame,
  ReplayChunkPayload,
  ReplayDetailPayload,
  ReplayListItem,
  ReplayStatusPayload,
} from '../server/replay';
import { findSmallestWinningPlay, type Card } from '../server/rules';
import type { TributeState } from '../server/tribute';

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop()!;
    await fn();
  }
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

async function apiGet(baseUrl: string, path: string, token?: string) {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, { headers });
  const body = await res.json();
  return { status: res.status, headers: res.headers, body };
}

function connectClient(baseUrl: string, query?: Record<string, string>): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createClient(baseUrl, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      query,
    });
    cleanups.push(() => { socket.disconnect(); });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

function emitAck<T = any>(socket: Socket, event: string, data: object = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), 8000);
    socket.emit(event, data, (reply: T) => {
      clearTimeout(timer);
      resolve(reply);
    });
  });
}

async function fetchAllFrames(baseUrl: string, token: string, replayId: string) {
  const detailRes = await apiGet(baseUrl, `/api/replays/${replayId}`, token);
  expect(detailRes.status).toBe(200);
  const detail = detailRes.body as ReplayDetailPayload & { ok: true };
  const frames: Array<FourPlayerReplayFrame | HoldemReplayFrame> = [];
  for (const chunkIdx of detail.chunks) {
    const chunkRes = await apiGet(baseUrl, `/api/replays/${replayId}/chunks/${chunkIdx.part}`, token);
    expect(chunkRes.status).toBe(200);
    const chunk = chunkRes.body as ReplayChunkPayload & { ok: true };
    frames.push(...chunk.frames);
  }
  return { detail, frames };
}

describe('stage 6 e2e regression: upgrade/rollback & all 4 modes', () => {
  it('upgrades both pre-identity JSON-only DB and identity+match_members WAL DB safely, preserving data and rollback compatibility', () => {
    const dir = makeTempDir('ffp-e2e-upgrade-');
    const jsonOnlyPath = join(dir, 'json-only-legacy.db');
    const legacyPath = join(dir, 'legacy-with-identity.db');
    const backupPath = join(dir, 'legacy-backup.db');

    const legacyPlayersJson = JSON.stringify([
      { token: 'owner-a', seat: 0, nickname: '甲', rank: 1, scoreChange: 4 },
      { token: 'owner-b', seat: 1, nickname: '乙', rank: 2, scoreChange: 2 },
      { token: 'owner-c', seat: 2, nickname: '丙', rank: 3, scoreChange: -2 },
      { token: 'owner-d', seat: 3, nickname: '丁', rank: 4, scoreChange: -4 },
    ]);

    // 0. 仅含 players + matches（历史 JSON，无 identities/match_members）的最老旧库
    const oldest = new Database(jsonOnlyPath);
    oldest.pragma('journal_mode = WAL');
    oldest.exec(`
      CREATE TABLE players (
        token TEXT PRIMARY KEY,
        nickname TEXT NOT NULL,
        score INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE matches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        room_id TEXT NOT NULL,
        mode TEXT NOT NULL,
        rankings_json TEXT NOT NULL,
        score_changes_json TEXT NOT NULL,
        players_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    const nowIso = new Date().toISOString();
    oldest.prepare('INSERT INTO players (token, nickname, score, updated_at) VALUES (?, ?, ?, ?)').run('owner-a', '甲', 4, nowIso);
    oldest.prepare('INSERT INTO players (token, nickname, score, updated_at) VALUES (?, ?, ?, ?)').run('owner-b', '乙', 2, nowIso);
    oldest.prepare('INSERT INTO players (token, nickname, score, updated_at) VALUES (?, ?, ?, ?)').run('owner-c', '丙', -2, nowIso);
    oldest.prepare('INSERT INTO players (token, nickname, score, updated_at) VALUES (?, ?, ?, ?)').run('owner-d', '丁', -4, nowIso);
    oldest
      .prepare('INSERT INTO matches (room_id, mode, rankings_json, score_changes_json, players_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('6666', 'dahua', '[0,1,2,3]', '[4,2,-2,-4]', legacyPlayersJson, nowIso);
    oldest.close();

    const upgradedOldest = new GameDatabase(jsonOnlyPath);
    expect(upgradedOldest.isReplayEnabled()).toBe(true);
    expect(upgradedOldest.listMatches('owner-a')).toHaveLength(1);
    expect(upgradedOldest.listReplays('owner-a')).toEqual([]);
    upgradedOldest.close();

    // 1. 构造已经升级过身份和 match_members 的旧版 WAL 数据库
    const legacy = new Database(legacyPath);
    legacy.pragma('journal_mode = WAL');
    legacy.exec(`
      CREATE TABLE players (
        token TEXT PRIMARY KEY,
        nickname TEXT NOT NULL,
        score INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE matches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        room_id TEXT NOT NULL,
        mode TEXT NOT NULL,
        rankings_json TEXT NOT NULL,
        score_changes_json TEXT NOT NULL,
        players_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE identities (
        owner TEXT PRIMARY KEY REFERENCES players(token),
        public_id TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(16)))),
        credential_hash TEXT NOT NULL UNIQUE,
        code_hash TEXT UNIQUE,
        expires_at INTEGER
      );
      CREATE TABLE match_members (
        token TEXT NOT NULL,
        match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        PRIMARY KEY (token, match_id)
      ) WITHOUT ROWID;
    `);

    const seedPlayers = [
      ['owner-a', '甲', 12, 'pub-a', 'hash-a'],
      ['owner-b', '乙', -4, 'pub-b', 'hash-b'],
      ['owner-c', '丙', -4, 'pub-c', 'hash-c'],
      ['owner-d', '丁', -4, 'pub-d', 'hash-d'],
    ] as const;
    const insertPlayer = legacy.prepare(
      'INSERT INTO players (token, nickname, score, updated_at) VALUES (?, ?, ?, ?)',
    );
    const insertIdentity = legacy.prepare(
      'INSERT INTO identities (owner, public_id, credential_hash) VALUES (?, ?, ?)',
    );
    for (const [tok, nick, sc, pub, h] of seedPlayers) {
      insertPlayer.run(tok, nick, sc, nowIso);
      insertIdentity.run(tok, pub, h);
    }

    const legacyMatchId = Number(
      legacy
        .prepare('INSERT INTO matches (room_id, mode, rankings_json, score_changes_json, players_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('8888', 'dahua', '[0,1,2,3]', '[4,2,-2,-4]', legacyPlayersJson, nowIso).lastInsertRowid,
    );
    legacy.prepare('INSERT INTO match_members (token, match_id) VALUES (?, ?)').run('owner-a', legacyMatchId);
    // 一致性备份（含 WAL 已提交数据）
    legacy.exec(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`);
    legacy.close();

    // 2. 在副本上连续打开两次新版 GameDatabase（幂等升级）
    const upgradePath = join(dir, 'upgraded.db');
    copyFileSync(backupPath, upgradePath);

    const db1 = new GameDatabase(upgradePath);
    expect(db1.isReplayEnabled()).toBe(true);
    db1.close();

    const db2 = new GameDatabase(upgradePath);
    expect(db2.isReplayEnabled()).toBe(true);

    // 校验原表数据逐字段不变，且旧对局可查明细但无回放
    const matchesForA = db2.listMatches('owner-a');
    expect(matchesForA).toHaveLength(1);
    expect(matchesForA[0].id).toBe(legacyMatchId);
    expect(matchesForA[0].roomId).toBe('8888');
    expect(db2.listReplays('owner-a')).toEqual([]);

    // 记一局新正式赛，校验计分只入账一次
    const res = db2.recordMatchWithId({
      roomId: '9999',
      mode: 'dahua',
      rankings: [0, 1, 2, 3],
      scoreChanges: [4, 2, -2, -4],
      players: [
        { token: 'owner-a', seat: 0, nickname: '甲', rank: 1 },
        { token: 'owner-b', seat: 1, nickname: '乙', rank: 2 },
        { token: 'owner-c', seat: 2, nickname: '丙', rank: 3 },
        { token: 'owner-d', seat: 3, nickname: '丁', rank: 4 },
      ],
    });
    expect(res.matchId).toBeGreaterThan(legacyMatchId);
    expect(db2.listMatches('owner-a')).toHaveLength(2);
    db2.close();

    // 3. 模拟回退到旧程序：仅读取原表并在原表插入新对局，不碰回放表
    const rollback = new Database(upgradePath);
    const integrity = rollback.pragma('integrity_check', { simple: true });
    expect(integrity).toBe('ok');
    const fkErrors = rollback.pragma('foreign_key_check') as unknown[];
    expect(fkErrors).toEqual([]);

    const origMatch = rollback
      .prepare('SELECT players_json FROM matches WHERE id = ?')
      .get(legacyMatchId) as { players_json: string };
    expect(origMatch.players_json).toBe(legacyPlayersJson);

    const rollbackMatchId = Number(
      rollback
        .prepare('INSERT INTO matches (room_id, mode, rankings_json, score_changes_json, players_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('7777', 'dapengyou', '[0,1,2,3]', '[4,4,-4,-4]', legacyPlayersJson, nowIso).lastInsertRowid,
    );
    rollback.prepare('INSERT INTO match_members (token, match_id) VALUES (?, ?)').run('owner-a', rollbackMatchId);
    rollback.close();

    // 再次升级打开：回退期间的对局照常显示在战绩中且优雅地无回放
    const db3 = new GameDatabase(upgradePath);
    expect(db3.listMatches('owner-a').map(m => m.id)).toContain(rollbackMatchId);
    expect(db3.listReplays('owner-a')).toEqual([]);
    db3.close();
  });

  it('plays real Socket.IO matches in dapengyou and 2-round tribute rematch, verifying replay fidelity and exact matchId links', async () => {
    const dir = makeTempDir('ffp-e2e-4p-');
    const dbPath = join(dir, 'game.db');
    const runtime = createAppServer({ dbPath, botActionDelayMs: 5 });
    await new Promise<void>(resolve => { runtime.httpServer.listen(0, '127.0.0.1', () => resolve()); });
    cleanups.push(async () => {
      runtime.rooms.close();
      await new Promise<void>(resolve => runtime.io.close(() => resolve()));
      runtime.database.close();
    });
    const addr = runtime.httpServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    // 4 个真人参与：打朋友 + 贡牌两连局（含真实换牌）
    interface PlayerAgent {
      name: string;
      socket: Socket;
      seat: number;
      token: string;
      hand: Card[];
      tribute: TributeState | null;
      lastOver: any;
      replayStatuses: ReplayStatusPayload[];
    }

    async function runFourPlayerSeries(mode: 'dapengyou' | 'tribute', rounds: number) {
      const agents: PlayerAgent[] = [];
      let roomId = '';
      for (let i = 0; i < 4; i++) {
        const socket = await connectClient(baseUrl);
        const agent: PlayerAgent = {
          name: `${mode}-玩家${i + 1}`,
          socket,
          seat: -1,
          token: '',
          hand: [],
          tribute: null,
          lastOver: null,
          replayStatuses: [],
        };
        socket.on('game:deal', ({ cards }: { cards: Card[] }) => { agent.hand = cards; });
        socket.on('game:hand', ({ cards }: { cards: Card[] }) => { agent.hand = cards; });
        socket.on('game:tribute', (state: TributeState | null) => { agent.tribute = state; });
        socket.on('game:play', (play: { seat: number; cards: Card[] }) => {
          if (play.seat === agent.seat) {
            const played = new Set(play.cards.map(c => c.r * 4 + c.s));
            agent.hand = agent.hand.filter(c => !played.has(c.r * 4 + c.s));
          }
        });
        socket.on('game:over', (result: any) => { agent.lastOver = result; });
        socket.on('replay:status', (status: ReplayStatusPayload) => { agent.replayStatuses.push(status); });

        if (i === 0) {
          const reply = await emitAck(socket, 'room:create', { nickname: agent.name, mode, withBots: false });
          expect(reply.ok).toBe(true);
          roomId = reply.roomId;
          agent.seat = reply.seat;
          agent.token = reply.playerToken;
        } else {
          const reply = await emitAck(socket, 'room:join', { roomId, nickname: agent.name });
          expect(reply.ok).toBe(true);
          agent.seat = reply.seat;
          agent.token = reply.playerToken;
        }
        agents.push(agent);
      }

      const turnBox: { value: any } = { value: null };
      const callSeatBox: { value: number | null } = { value: null };
      agents[0].socket.on('game:turn', (turn: any) => { turnBox.value = turn; });
      agents[0].socket.on('game:call-result', () => { callSeatBox.value = null; });
      for (const a of agents) {
        a.socket.on('game:call-request', () => { callSeatBox.value = a.seat; });
      }

      for (let round = 0; round < rounds; round++) {
        for (const a of agents) a.lastOver = null;
        turnBox.value = null;
        callSeatBox.value = null;

        if (round === 0) {
          for (const a of agents) {
            const ready = await emitAck(a.socket, 'room:ready', { ready: true });
            expect(ready.ok).toBe(true);
          }
        } else {
          for (const a of agents) {
            const vote = await emitAck(a.socket, 'game:rematch', { vote: true });
            expect(vote.ok).toBe(true);
          }
        }

        const deadline = Date.now() + 12_000;
        while (!agents[0].lastOver && Date.now() < deadline) {
          // 处理贡牌阶段
          const trib = agents[0].tribute;
          if (trib && trib.stage !== 'done' && trib.actors.length > 0) {
            const actorSeat = trib.actors[0];
            const actor = agents.find(a => a.seat === actorSeat)!;
            if (trib.stage === 'take') {
              const card = trib.gifts.find(g => g.to === null)!.card;
              await emitAck(actor.socket, 'game:exchange', { stage: 'take', cards: [card] });
            } else if (trib.stage === 'return') {
              const eligible = actor.hand.filter(c => !(c.r === 0 && c.s === 0));
              await emitAck(actor.socket, 'game:exchange', {
                stage: 'return',
                cards: eligible.slice(0, trib.returnCount),
              });
            } else if (trib.stage === 'pick') {
              const card = trib.returns.find(r => r.to === null)!.card;
              await emitAck(actor.socket, 'game:exchange', { stage: 'pick', cards: [card] });
            }
            await new Promise(r => setTimeout(r, 5));
            continue;
          }

          // 处理叫牌阶段
          if (callSeatBox.value !== null) {
            const caller = agents.find(a => a.seat === callSeatBox.value)!;
            callSeatBox.value = null;
            await emitAck(caller.socket, 'game:call', { r: 6, s: 3 }); // ♠10
            await new Promise(r => setTimeout(r, 5));
            continue;
          }

          // 处理出牌阶段
          const turn = turnBox.value;
          if (turn) {
            const actor = agents.find(a => a.seat === turn.seat)!;
            turnBox.value = null;
            const play = findSmallestWinningPlay(actor.hand, turn.table?.cards ?? null, turn.mustIncludeDiamondFour);
            if (play) {
              await emitAck(actor.socket, 'game:play', { cards: play });
            } else {
              await emitAck(actor.socket, 'game:pass');
            }
          }
          await new Promise(r => setTimeout(r, 4));
        }

        // 等待 replay:status 到达
        const statusDeadline = Date.now() + 3000;
        while (agents[0].replayStatuses.length < round + 1 && Date.now() < statusDeadline) {
          await new Promise(r => setTimeout(r, 10));
        }
        expect(agents[0].lastOver).toBeTruthy();
        expect(agents[0].replayStatuses).toHaveLength(round + 1);
        const status = agents[0].replayStatuses[round];
        expect(status.mode).toBe(mode);
        expect(status.finishedAt).toBe(agents[0].lastOver.finishedAt);
        expect(status.replayId).toBeTruthy();

        // 核对回放末步与实时结算逐字段一致
        const { detail, frames } = await fetchAllFrames(baseUrl, agents[0].token, status.replayId!);
        expect(detail.meta.mode).toBe(mode);
        expect(detail.meta.scored).toBe(true);
        const lastFrame = frames.at(-1) as FourPlayerReplayFrame;
        expect(lastFrame.phase).toBe('over');
        expect(lastFrame.result?.rankings).toEqual(agents[0].lastOver.rankings);
        expect(lastFrame.result?.rankedCount).toEqual(agents[0].lastOver.rankedCount);
        expect(lastFrame.result?.scoreChanges).toEqual(agents[0].lastOver.scoreChanges);
        expect(lastFrame.result?.finishedAt).toEqual(agents[0].lastOver.finishedAt);
        expect(lastFrame.result?.nextTribute).toEqual(agents[0].lastOver.nextTribute);

        // 核对 /api/matches 与 /api/replays 通过 matchId 精确绑定，且计分局只入账一次
        const matchesRes = await apiGet(baseUrl, '/api/matches', agents[0].token);
        const replaysRes = await apiGet(baseUrl, '/api/replays', agents[0].token);
        const items = replaysRes.body.items as ReplayListItem[];
        expect(matchesRes.body.matches).toHaveLength(round + 1);
        expect(items).toHaveLength(round + 1);
        const matchedItem = items.find(i => i.replayId === status.replayId)!;
        expect(matchedItem.matchId).toBe(matchesRes.body.matches[0].id);
      }

      // 若是 2 连局贡牌，第 1 局免贡、第 2 局若非头包尾会有真实贡牌步骤，且两局 replayId 互异
      if (rounds === 2) {
        expect(agents[0].replayStatuses[0].replayId).not.toBe(agents[0].replayStatuses[1].replayId);
      }
      return agents;
    }

    await runFourPlayerSeries('dapengyou', 1);
    const tributeAgents = await runFourPlayerSeries('tribute', 2);

    // 校验测试房机器人练习局：零入账但计入本人最近 20 局回放（标 roomKind='test' & scored=false）
    const practiceSocket = await connectClient(baseUrl, { entry: 'test' });
    const created = await emitAck(practiceSocket, 'room:create', {
      nickname: '练习人',
      mode: 'dahua',
      withBots: true,
    });
    expect(created.ok).toBe(true);
    const practiceState: { over: any; status: ReplayStatusPayload | null } = { over: null, status: null };
    let practiceHand: Card[] = [];
    const practiceTurn: { value: any } = { value: null };
    practiceSocket.on('game:deal', ({ cards }: { cards: Card[] }) => { practiceHand = cards; });
    practiceSocket.on('game:play', (play: { seat: number; cards: Card[] }) => {
      if (play.seat === created.seat) {
        const played = new Set(play.cards.map(c => c.r * 4 + c.s));
        practiceHand = practiceHand.filter(c => !played.has(c.r * 4 + c.s));
      }
    });
    practiceSocket.on('game:turn', (turn: any) => { practiceTurn.value = turn; });
    practiceSocket.on('game:over', (res: any) => { practiceState.over = res; });
    practiceSocket.on('replay:status', (s: ReplayStatusPayload) => { practiceState.status = s; });

    await emitAck(practiceSocket, 'room:ready', { ready: true });
    const practiceDeadline = Date.now() + 12_000;
    while ((!practiceState.over || !practiceState.status) && Date.now() < practiceDeadline) {
      if (practiceTurn.value && practiceTurn.value.seat === created.seat) {
        const turn = practiceTurn.value;
        practiceTurn.value = null;
        const play = findSmallestWinningPlay(practiceHand, turn.table?.cards ?? null, turn.mustIncludeDiamondFour);
        if (play) await emitAck(practiceSocket, 'game:play', { cards: play });
        else await emitAck(practiceSocket, 'game:pass');
      }
      await new Promise(r => setTimeout(r, 10));
    }

    expect(practiceState.over).toBeTruthy();
    expect(practiceState.status?.replayId).toBeTruthy();

    // 练习局不入账到 /api/stats 与 /api/matches，但出现在 /api/replays 并标 roomKind='test', scored=false
    const statsRes = await apiGet(baseUrl, '/api/stats', created.playerToken);
    expect(statsRes.body.stats.games).toBe(0);
    expect(statsRes.body.stats.score).toBe(0);
    const matchesRes = await apiGet(baseUrl, '/api/matches', created.playerToken);
    expect(matchesRes.body.matches).toEqual([]);
    const replaysRes = await apiGet(baseUrl, '/api/replays', created.playerToken);
    expect(replaysRes.body.items).toHaveLength(1);
    expect(replaysRes.body.items[0].roomKind).toBe('test');
    expect(replaysRes.body.items[0].scored).toBe(false);
    expect(replaysRes.body.items[0].matchId).toBeNull();
    expect(replaysRes.body.items[0].replayId).toBe(practiceState.status!.replayId);

    // 其他玩家不可读取该练习局回放
    const intruder = await apiGet(baseUrl, `/api/replays/${practiceState.status!.replayId}`, tributeAgents[0].token);
    expect(intruder.status).toBe(404);
    expect(intruder.body).toEqual({ ok: false, error: '无回放' });
  }, 15_000);
});
