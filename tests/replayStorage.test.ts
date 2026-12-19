import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GameDatabase } from '../server/db';
import {
  decodeCard,
  encodeCard,
  generateReplayId,
  MAX_CHUNK_FRAMES,
  REPLAY_RETENTION_LIMIT,
  REPLAY_ROW_OVERHEAD_BYTES,
  REPLAY_SCHEMA_VERSION,
  ReplayChunkBuilder,
  type FourPlayerReplayFrame,
  type ReplayArchiveInput,
  type ReplayArchiveMember,
  type ReplayMeta,
} from '../server/replay';

const tempDirectories: string[] = [];

afterEach(() => {
  for (const directory of tempDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function makeTempFile(name: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'ffp-replay-s1-'));
  tempDirectories.push(dir);
  return path.join(dir, name);
}

function makeSampleFrame(seq: number, isOver = false): FourPlayerReplayFrame {
  const fullHands = [
    Array.from({ length: 13 }, (_, i) => i),
    Array.from({ length: 13 }, (_, i) => 13 + i),
    Array.from({ length: 13 }, (_, i) => 26 + i),
    Array.from({ length: 13 }, (_, i) => 39 + i),
  ];
  if (isOver) {
    return {
      kind: 'four-player',
      seq,
      phase: 'over',
      action: 'over',
      actorSeat: null,
      source: 'system',
      nextActors: [],
      hands: [[], [13], [26, 27], [39, 40, 41]],
      cardCounts: [0, 1, 2, 3],
      table: null,
      tableActions: [null, null, null, null],
      rankings: [0, 1, 2, 3],
      isLead: false,
      mustIncludeDiamondFour: false,
      call: null,
      tribute: null,
      result: {
        rankings: [0, 1, 2, 3],
        rankedCount: 4,
        scoreChanges: [4, 2, -2, -4],
        totals: [
          { seat: 0, nickname: '甲', score: 4 },
          { seat: 1, nickname: '乙', score: 2 },
          { seat: 2, nickname: '丙', score: -2 },
          { seat: 3, nickname: '丁', score: -4 },
        ],
        remainingHands: [[], [13], [26, 27], [39, 40, 41]],
        lastPlay: { seat: 0, cards: [0], type: 'SINGLE' },
        nextTribute: null,
        finishedAt: 1_700_000_000_000 + seq,
      },
    };
  }
  return {
    kind: 'four-player',
    seq,
    phase: 'playing',
    action: seq === 0 ? 'deal' : 'play',
    actorSeat: seq === 0 ? null : seq % 4,
    source: seq === 0 ? 'system' : 'human',
    nextActors: [(seq + 1) % 4],
    params: seq === 0 ? undefined : { cards: [seq % 52], playType: 'SINGLE' },
    hands: fullHands,
    cardCounts: [13, 13, 13, 13],
    table: seq === 0 ? null : { seat: seq % 4, cards: [seq % 52], type: 'SINGLE' },
    tableActions: [null, null, null, null],
    rankings: [],
    isLead: seq === 0,
    mustIncludeDiamondFour: seq === 0,
    call: null,
    tribute: null,
  };
}

function buildSampleArchive(options: {
  replayId?: string;
  frameCount?: number;
  scored?: boolean;
  matchId?: number | null;
  roomKind?: 'normal' | 'test';
  members: ReplayArchiveMember[];
  finishedAt?: number;
}): ReplayArchiveInput {
  const replayId = options.replayId ?? generateReplayId();
  const frameCount = options.frameCount ?? 3;
  const finishedAt = options.finishedAt ?? 1_700_000_000_000;
  const builder = new ReplayChunkBuilder();
  for (let i = 0; i < frameCount; i++) {
    const isOver = i === frameCount - 1;
    builder.push(makeSampleFrame(i, isOver));
    if (i === 0) builder.addNode({ seq: 0, kind: 'start', label: '发牌' });
    if (isOver) builder.addNode({ seq: i, kind: 'over', label: '结算' });
  }
  const meta: ReplayMeta = {
    schemaVersion: REPLAY_SCHEMA_VERSION,
    replayId,
    mode: 'dahua',
    roomId: '1234',
    roomKind: options.roomKind ?? 'normal',
    scored: options.scored ?? false,
    startedAt: finishedAt - 60_000,
    finishedAt,
    seats: [
      { seat: 0, nickname: '甲', isBot: false, score: 0 },
      { seat: 1, nickname: '乙', isBot: false, score: 0 },
      { seat: 2, nickname: '丙', isBot: true, score: 0 },
      { seat: 3, nickname: '丁', isBot: true, score: 0 },
    ],
  };
  const sealed = builder.seal(meta, options.members, options.matchId ?? null);
  if (!sealed) throw new Error('failed to build sample archive');
  return sealed;
}

describe('阶段 1：回放格式、迁移、归档与 20 局清理', () => {
  it('牌面 0~51 编解码可逆且拒绝越界牌面', () => {
    for (let r = 0; r < 13; r++) {
      for (let s = 0; s < 4; s++) {
        const key = encodeCard({ r, s });
        expect(key).toBe(r * 4 + s);
        expect(decodeCard(key)).toEqual({ r, s });
      }
    }
    expect(() => encodeCard({ r: 13, s: 0 })).toThrow();
    expect(() => encodeCard({ r: 0, s: 4 })).toThrow();
    expect(() => decodeCard(-1)).toThrow();
    expect(() => decodeCard(52)).toThrow();
  });

  it('新库、旧 JSON 库和已升级身份库各打开两遍，原数据不变且外键干净', () => {
    // 1) 新库
    const freshFile = makeTempFile('fresh.db');
    for (let i = 0; i < 2; i++) {
      const db = new GameDatabase(freshFile);
      expect(db.isReplayEnabled()).toBe(true);
      db.close();
    }

    // 2) 仅历史 JSON 的旧库
    const legacyFile = makeTempFile('legacy.db');
    const legacy = new Database(legacyFile);
    legacy.exec(`
      CREATE TABLE players(token TEXT PRIMARY KEY, nickname TEXT, score INTEGER, updated_at TEXT);
      INSERT INTO players VALUES ('tok-1','甲',40,'2026-01-01'), ('tok-2','乙',12,'2026-01-02');
      CREATE TABLE matches(id INTEGER PRIMARY KEY, room_id TEXT, mode TEXT, rankings_json TEXT,
        score_changes_json TEXT, players_json TEXT, created_at TEXT);
      INSERT INTO matches VALUES(1,'8888','dahua','[0,1]','[4,2]',
        '[{"seat":0,"token":"tok-1","nickname":"甲"},{"seat":1,"token":"tok-2","nickname":"乙"}]',
        '2026-01-01');
    `);
    const origPlayers = legacy.prepare('SELECT * FROM players ORDER BY token').all();
    const origMatches = legacy.prepare('SELECT * FROM matches ORDER BY id').all();
    legacy.close();

    for (let i = 0; i < 2; i++) {
      const db = new GameDatabase(legacyFile);
      expect(db.isReplayEnabled()).toBe(true);
      expect(db.authenticate('tok-1')?.score).toBe(40);
      expect(db.listMatches('tok-1')).toHaveLength(1);
      expect(db.listReplays('tok-1')).toEqual([]);
      db.close();
    }

    const inspect = new Database(legacyFile, { readonly: true });
    expect(inspect.prepare('SELECT * FROM players ORDER BY token').all()).toEqual(origPlayers);
    expect(inspect.prepare('SELECT * FROM matches ORDER BY id').all()).toEqual(origMatches);
    expect(inspect.pragma('foreign_key_check')).toEqual([]);
    const tables = inspect.prepare(`
      SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('replays', 'replay_members', 'replay_chunks')
      ORDER BY name
    `).all();
    expect(tables).toEqual([{ name: 'replay_chunks' }, { name: 'replay_members' }, { name: 'replays' }]);
    inspect.close();

    // 3) 已经升级过身份和 match_members 的旧库（无回放表）
    const upgradedFile = makeTempFile('upgraded.db');
    const pre = new GameDatabase(upgradedFile);
    pre.getOrCreatePlayer('u1', '已升级');
    const { matchId } = pre.recordMatchWithId({
      roomId: '7777',
      mode: 'dahua',
      rankings: [0],
      scoreChanges: [4],
      players: [{ seat: 0, token: 'u1', nickname: '已升级' }],
    });
    expect(matchId).toBe(1);
    pre.close();
    const dropReplay = new Database(upgradedFile);
    dropReplay.exec('DROP TABLE replay_chunks; DROP TABLE replay_members; DROP TABLE replays;');
    dropReplay.close();

    for (let i = 0; i < 2; i++) {
      const db = new GameDatabase(upgradedFile);
      expect(db.isReplayEnabled()).toBe(true);
      expect(db.authenticate('u1')?.score).toBe(4);
      expect(db.listMatches('u1')).toHaveLength(1);
      db.close();
    }
  });

  it('仅回放建表失败时停用回放读写，原有积分与战绩照常服务', () => {
    const file = makeTempFile('broken-replay.db');
    const init = new GameDatabase(file);
    init.getOrCreatePlayer('p1', '老玩家');
    init.close();

    const tamper = new Database(file);
    tamper.exec('DROP TABLE replay_chunks; DROP TABLE replay_members; DROP TABLE replays;');
    tamper.exec('CREATE VIEW replays AS SELECT 1 AS id;');
    tamper.close();

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const db = new GameDatabase(file);
      expect(db.isReplayEnabled()).toBe(false);
      const totals = db.recordMatch({
        roomId: '1001',
        mode: 'dahua',
        rankings: [0],
        scoreChanges: [4],
        players: [{ seat: 0, token: 'p1', nickname: '老玩家' }],
      });
      expect(totals[0].score).toBe(4);
      expect(db.listMatches('p1')).toHaveLength(1);
      const archive = buildSampleArchive({
        members: [{ owner: 'p1', seat: 0, summary: { rank: 1, scoreChange: 4, playerCount: 4 } }],
      });
      expect(db.archiveReplay(archive)).toEqual({ ok: false, reason: 'disabled' });
      expect(db.getReplayDetail('p1', archive.meta.replayId)).toEqual({ status: 'disabled' });
      db.close();
    } finally {
      warn.mockRestore();
    }
  });

  it('多块样本压缩落库再读取逐字段完全一致，并精确关联 matchId', () => {
    const db = new GameDatabase(':memory:');
    db.getOrCreatePlayer('tok-a', '甲');
    db.getOrCreatePlayer('tok-b', '乙');

    const { matchId, totals } = db.recordMatchWithId({
      roomId: '1234',
      mode: 'dahua',
      rankings: [0, 1],
      scoreChanges: [4, 2, -2, -4],
      players: [
        { seat: 0, token: 'tok-a', nickname: '甲' },
        { seat: 1, token: 'tok-b', nickname: '乙' },
      ],
    });
    expect(totals.find(p => p.token === 'tok-a')?.score).toBe(4);

    // 140 帧覆盖 3 个分块（64 + 64 + 12）
    const totalFrames = MAX_CHUNK_FRAMES * 2 + 12;
    const expectedFrames: FourPlayerReplayFrame[] = [];
    const builder = new ReplayChunkBuilder();
    for (let i = 0; i < totalFrames; i++) {
      const frame = makeSampleFrame(i, i === totalFrames - 1);
      expectedFrames.push(frame);
      builder.push(frame);
    }
    builder.addNode({ seq: 0, kind: 'start', label: '发牌' });
    builder.addNode({ seq: totalFrames - 1, kind: 'over', label: '结算' });
    const replayId = generateReplayId();
    const meta: ReplayMeta = {
      schemaVersion: REPLAY_SCHEMA_VERSION,
      replayId,
      mode: 'dahua',
      roomId: '1234',
      roomKind: 'normal',
      scored: true,
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_060_000,
      seats: [
        { seat: 0, nickname: '甲', isBot: false, score: 0 },
        { seat: 1, nickname: '乙', isBot: false, score: 0 },
        { seat: 2, nickname: '丙', isBot: true, score: 0 },
        { seat: 3, nickname: '丁', isBot: true, score: 0 },
      ],
    };
    const sealed = builder.seal(meta, [
      { owner: 'tok-a', seat: 0, summary: { rank: 1, scoreChange: 4, playerCount: 4 } },
      { owner: 'tok-b', seat: 1, summary: { rank: 2, scoreChange: 2, playerCount: 4 } },
    ], matchId)!;

    expect(sealed.chunks).toHaveLength(3);
    const archived = db.archiveReplay(sealed);
    expect(archived).toMatchObject({ ok: true, replayId });

    const listA = db.listReplays('tok-a');
    expect(listA).toHaveLength(1);
    expect(listA[0]).toMatchObject({
      replayId,
      matchId,
      mode: 'dahua',
      scored: true,
      seat: 0,
      rank: 1,
      scoreChange: 4,
      frameCount: totalFrames,
    });

    const detail = db.getReplayDetail('tok-b', replayId);
    expect(detail.status).toBe('ok');
    if (detail.status === 'ok') {
      expect(detail.detail.mySeat).toBe(1);
      expect(detail.detail.totalFrames).toBe(totalFrames);
      expect(detail.detail.chunks).toEqual([
        { part: 0, startSeq: 0, endSeq: 63, frameCount: 64 },
        { part: 1, startSeq: 64, endSeq: 127, frameCount: 64 },
        { part: 2, startSeq: 128, endSeq: 139, frameCount: 12 },
      ]);
    }

    const decoded: FourPlayerReplayFrame[] = [];
    for (let part = 0; part < 3; part++) {
      const chunkRes = db.getReplayChunk('tok-a', replayId, part);
      expect(chunkRes.status).toBe('ok');
      if (chunkRes.status === 'ok') {
        decoded.push(...(chunkRes.chunk.frames as FourPlayerReplayFrame[]));
      }
    }
    expect(decoded).toEqual(expectedFrames);
    db.close();
  });

  it('0/1/20/21 局与交错淘汰正确清理，最后一位权限者移除后无孤立分块，原战绩不删', () => {
    const file = makeTempFile('retention.db');
    const db = new GameDatabase(file);
    db.getOrCreatePlayer('a', '甲');
    db.getOrCreatePlayer('b', '乙');

    // 0 局
    expect(db.listReplays('a')).toEqual([]);

    // 第 1 局：甲乙同打（计分局）
    const { matchId: sharedMatchId } = db.recordMatchWithId({
      roomId: '1001',
      mode: 'dahua',
      rankings: [0, 1],
      scoreChanges: [4, -4],
      players: [
        { seat: 0, token: 'a', nickname: '甲' },
        { seat: 1, token: 'b', nickname: '乙' },
      ],
    });
    const shared = buildSampleArchive({
      scored: true,
      matchId: sharedMatchId,
      members: [
        { owner: 'a', seat: 0, summary: { rank: 1, scoreChange: 4, playerCount: 4 } },
        { owner: 'b', seat: 1, summary: { rank: 2, scoreChange: -4, playerCount: 4 } },
      ],
    });
    expect(db.archiveReplay(shared).ok).toBe(true);
    expect(db.listReplays('a')).toHaveLength(1);
    expect(db.listReplays('b')).toHaveLength(1);

    // 甲再打 19 局（合计 20 局），仍保留第 1 局
    for (let i = 0; i < REPLAY_RETENTION_LIMIT - 1; i++) {
      const rep = buildSampleArchive({
        scored: false,
        members: [{ owner: 'a', seat: 0, summary: { rank: 1, scoreChange: 0, playerCount: 4 } }],
      });
      expect(db.archiveReplay(rep).ok).toBe(true);
    }
    expect(db.listReplays('a')).toHaveLength(20);
    expect(db.hasReplayAccess('a', shared.meta.replayId)).toBe(true);

    // 甲打第 21 局：甲失去第 1 局访问权，但乙仍保有第 1 局，内容不回收
    const a21 = buildSampleArchive({
      scored: false,
      members: [{ owner: 'a', seat: 0, summary: { rank: 1, scoreChange: 0, playerCount: 4 } }],
    });
    const res21 = db.archiveReplay(a21);
    expect(res21).toMatchObject({ ok: true, reclaimedReplays: 0 });
    expect(db.listReplays('a')).toHaveLength(20);
    expect(db.hasReplayAccess('a', shared.meta.replayId)).toBe(false);
    expect(db.getReplayDetail('a', shared.meta.replayId)).toEqual({ status: 'not_found' });
    expect(db.getReplayChunk('a', shared.meta.replayId, 0)).toEqual({ status: 'not_found' });
    // 甲的战绩仍在
    expect(db.listMatches('a').some(m => m.id === sharedMatchId)).toBe(true);
    // 乙仍可读第 1 局
    expect(db.hasReplayAccess('b', shared.meta.replayId)).toBe(true);
    expect(db.getReplayDetail('b', shared.meta.replayId).status).toBe('ok');
    expect(db.getReplayChunk('b', shared.meta.replayId, 0).status).toBe('ok');

    // 乙再打 20 局，把第 1 局挤出乙的最近 20 局 -> 最后一个权限移除，回收 replays 与 replay_chunks
    for (let i = 0; i < REPLAY_RETENTION_LIMIT; i++) {
      const rep = buildSampleArchive({
        scored: false,
        members: [{ owner: 'b', seat: 1, summary: { rank: 1, scoreChange: 0, playerCount: 4 } }],
      });
      const res = db.archiveReplay(rep);
      expect(res.ok).toBe(true);
      if (i === REPLAY_RETENTION_LIMIT - 1) {
        expect(res).toMatchObject({ ok: true, reclaimedReplays: 1 });
      }
    }
    expect(db.hasReplayAccess('b', shared.meta.replayId)).toBe(false);
    expect(db.listMatches('a').some(m => m.id === sharedMatchId)).toBe(true);
    expect(db.listMatches('b').some(m => m.id === sharedMatchId)).toBe(true);
    db.close();

    // 直接检查底层表：无孤立 replay_chunks，replays 仅剩 40 条（甲 20 + 乙 20），且列表走索引
    const raw = new Database(file, { readonly: true });
    const orphanChunks = raw.prepare(`
      SELECT COUNT(*) AS c FROM replay_chunks rc
      LEFT JOIN replays r ON r.id = rc.replay_pk
      WHERE r.id IS NULL
    `).get() as { c: number };
    expect(orphanChunks.c).toBe(0);
    const sharedStillExists = raw.prepare('SELECT 1 FROM replays WHERE replay_id = ?').get(shared.meta.replayId);
    expect(sharedStillExists).toBeUndefined();
    const replayCount = (raw.prepare('SELECT COUNT(*) AS c FROM replays').get() as { c: number }).c;
    expect(replayCount).toBe(40);
    const plan = raw.prepare(`
      EXPLAIN QUERY PLAN
      SELECT r.replay_id FROM identities i
      JOIN replay_members rm ON rm.identity_id = i.public_id
      JOIN replays r ON r.id = rm.replay_pk
      WHERE i.owner = ?
      ORDER BY rm.replay_pk DESC
      LIMIT 20
    `).all('a') as { detail: string }[];
    const planText = plan.map(p => p.detail).join(' | ');
    expect(planText).toContain('SEARCH rm USING PRIMARY KEY (identity_id=?)');
    expect(planText).not.toContain('SCAN');
    expect(planText).not.toContain('TEMP B-TREE');
    raw.close();
  });

  it('事务中途失败或超出逻辑总量预算时完整回滚，保留既有权限与逻辑计数', () => {
    const firstArchive = buildSampleArchive({
      members: [{ owner: 'a', seat: 0, summary: { rank: 1, scoreChange: 0, playerCount: 4 } }],
    });
    const oneSize = firstArchive.totalBytes + REPLAY_ROW_OVERHEAD_BYTES;
    // 预算只够存 1 份，不够存第 2 份
    const db = new GameDatabase(':memory:', { replayBudgetBytes: oneSize + 100 });
    db.getOrCreatePlayer('a', '甲');

    expect(db.archiveReplay(firstArchive).ok).toBe(true);
    expect(db.getReplayLogicalBytes()).toBe(oneSize);

    const secondArchive = buildSampleArchive({
      members: [{ owner: 'a', seat: 0, summary: { rank: 1, scoreChange: 0, playerCount: 4 } }],
    });
    expect(db.archiveReplay(secondArchive)).toEqual({ ok: false, reason: 'budget-exceeded' });
    expect(db.getReplayLogicalBytes()).toBe(oneSize);
    expect(db.listReplays('a')).toHaveLength(1);
    expect(db.listReplays('a')[0].replayId).toBe(firstArchive.meta.replayId);

    // 计分局成员与 match_members 不一致时回滚
    const { matchId } = db.recordMatchWithId({
      roomId: '9999',
      mode: 'dahua',
      rankings: [0],
      scoreChanges: [4],
      players: [{ seat: 0, token: 'a', nickname: '甲' }],
    });
    db.getOrCreatePlayer('b', '乙');
    const mismatched = buildSampleArchive({
      scored: true,
      matchId,
      members: [
        { owner: 'a', seat: 0, summary: { rank: 1, scoreChange: 4, playerCount: 4 } },
        { owner: 'b', seat: 1, summary: { rank: 2, scoreChange: -4, playerCount: 4 } },
      ],
    });
    const dbLarge = new GameDatabase(':memory:');
    dbLarge.getOrCreatePlayer('a', '甲');
    dbLarge.getOrCreatePlayer('b', '乙');
    const { matchId: m2 } = dbLarge.recordMatchWithId({
      roomId: '9999',
      mode: 'dahua',
      rankings: [0],
      scoreChanges: [4],
      players: [{ seat: 0, token: 'a', nickname: '甲' }],
    });
    mismatched.matchId = m2;
    expect(dbLarge.archiveReplay(mismatched)).toEqual({ ok: false, reason: 'match-members-mismatch' });
    expect(dbLarge.listReplays('a')).toEqual([]);
    expect(dbLarge.getReplayLogicalBytes()).toBe(0);
    db.close();
    dbLarge.close();
  });

  it('身份迁移后新凭证无缝保留历史回放权限，旧凭证失效', () => {
    const file = makeTempFile('transfer-replay.db');
    const db = new GameDatabase(file);
    db.getOrCreatePlayer('old-tok', '老王');
    const rep = buildSampleArchive({
      members: [{ owner: 'old-tok', seat: 0, summary: { rank: 1, scoreChange: 0, playerCount: 4 } }],
    });
    expect(db.archiveReplay(rep).ok).toBe(true);

    const { code } = db.issueTransfer('old-tok');
    const nextTok = 't_' + 'a'.repeat(64);
    const bound = db.bindTransfer(code, nextTok);
    expect(bound.token).toBe('old-tok');
    expect(db.authenticate('old-tok')).toBeUndefined();
    const authed = db.authenticate(nextTok)!;
    expect(authed.token).toBe('old-tok');
    expect(db.listReplays(authed.token).map(item => item.replayId)).toEqual([rep.meta.replayId]);
    expect(db.getReplayDetail(authed.token, rep.meta.replayId).status).toBe('ok');
    db.close();

    // 重开后逻辑字节合计仍正确且仍可读
    const reopened = new GameDatabase(file);
    expect(reopened.getReplayLogicalBytes()).toBe(rep.totalBytes + REPLAY_ROW_OVERHEAD_BYTES);
    expect(reopened.getReplayDetail(reopened.authenticate(nextTok)!.token, rep.meta.replayId).status).toBe('ok');
    reopened.close();
  });

  it('坏块、不支持版本与解压超限返回 corrupt 而非崩溃', () => {
    const file = makeTempFile('corrupt.db');
    const db = new GameDatabase(file);
    db.getOrCreatePlayer('p1', '甲');
    const rep = buildSampleArchive({
      members: [{ owner: 'p1', seat: 0, summary: { rank: 1, scoreChange: 0, playerCount: 4 } }],
    });
    expect(db.archiveReplay(rep).ok).toBe(true);
    db.close();

    // 破坏 chunk 载荷（超过 128 KiB 的解压炸弹）
    const raw = new Database(file);
    const bomb = gzipSync(Buffer.alloc(200 * 1024, 0x41));
    raw.prepare('UPDATE replay_chunks SET payload = ? WHERE part = 0').run(bomb);
    raw.close();

    const db2 = new GameDatabase(file);
    expect(db2.getReplayChunk('p1', rep.meta.replayId, 0)).toEqual({ status: 'corrupt' });
    db2.close();

    // 篡改版本号为不支持的 v99
    const raw2 = new Database(file);
    raw2.prepare('UPDATE replays SET schema_version = 99 WHERE replay_id = ?').run(rep.meta.replayId);
    raw2.close();

    const db3 = new GameDatabase(file);
    expect(db3.getReplayDetail('p1', rep.meta.replayId)).toEqual({ status: 'corrupt' });
    expect(db3.getReplayChunk('p1', rep.meta.replayId, 0)).toEqual({ status: 'corrupt' });
    db3.close();
  });
});
