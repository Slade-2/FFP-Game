import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GameDatabase } from '../server/db';

const tempDirectories: string[] = [];

afterEach(() => {
  for (const directory of tempDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('M5 SQLite 持久化', () => {
  it('累计玩家积分并写入对局记录', () => {
    const db = new GameDatabase(':memory:');
    db.getOrCreatePlayer('token-a', '甲');
    db.getOrCreatePlayer('token-b', '乙');

    const totals = db.recordMatch({
      roomId: '1234',
      mode: 'dahua',
      rankings: [0, 1],
      scoreChanges: [4, -4],
      players: [
        { seat: 0, token: 'token-a', nickname: '甲' },
        { seat: 1, token: 'token-b', nickname: '乙' },
      ],
    });

    expect(totals.find((item) => item.token === 'token-a')?.score).toBe(4);
    expect(totals.find((item) => item.token === 'token-b')?.score).toBe(-4);
    expect(db.leaderboard()[0]).toMatchObject({ nickname: '甲', score: 4 });
    db.close();
  });

  it('数据库文件重开后积分仍存在', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'ffp-db-'));
    tempDirectories.push(directory);
    const file = path.join(directory, 'game.db');

    const first = new GameDatabase(file);
    first.getOrCreatePlayer('persistent-token', '常客');
    first.recordMatch({
      roomId: '5678',
      mode: 'dapengyou',
      rankings: [0, 1],
      scoreChanges: [2, 2],
      players: [
        { seat: 0, token: 'persistent-token', nickname: '常客' },
      ],
    });
    first.close();

    const second = new GameDatabase(file);
    expect(second.getOrCreatePlayer('persistent-token', '常客').score).toBe(2);
    second.close();
  });

  it('可按玩家查询倒序对局记录与得分明细', () => {
    const db = new GameDatabase(':memory:');
    db.getOrCreatePlayer('history-token', '记录玩家');
    db.recordMatch({
      roomId: '1001',
      mode: 'dahua',
      rankings: [0, 1, 2, 3],
      scoreChanges: [4, 2, -2, -4],
      players: [
        { seat: 0, token: 'history-token', nickname: '记录玩家' },
        { seat: 1, token: 'other-a', nickname: '甲' },
        { seat: 2, token: 'other-b', nickname: '乙' },
        { seat: 3, token: 'other-c', nickname: '丙' },
      ],
    });
    db.recordMatch({
      roomId: '1002',
      mode: 'dapengyou',
      rankings: [0, 1, 2, 3],
      scoreChanges: [-4, -4, 4, 4],
      players: [
        { seat: 0, token: 'history-token', nickname: '记录玩家' },
        { seat: 1, token: 'other-a', nickname: '甲' },
        { seat: 2, token: 'other-b', nickname: '乙' },
        { seat: 3, token: 'other-c', nickname: '丙' },
      ],
    });

    const records = db.listMatches('history-token');
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({
      roomId: '1002',
      mode: 'dapengyou',
      rank: 1,
      scoreChange: -4,
    });
    expect(records[1]).toMatchObject({
      roomId: '1001',
      mode: 'dahua',
      rank: 1,
      scoreChange: 4,
    });
    expect(records[1]?.players.find((player) => player.seat === 1)).toMatchObject({
      nickname: '甲',
      rank: 2,
      scoreChange: 2,
    });
    db.close();
  });
});

it('旧库首次打开即回填成员索引，忽略无效 JSON，重复打开不重复计分', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'ffp-legacy-'));
  tempDirectories.push(directory);
  const file = path.join(directory, 'legacy.db');
  const legacy = new Database(file);
  legacy.exec(`
    CREATE TABLE matches (
      id INTEGER PRIMARY KEY, room_id TEXT, mode TEXT, rankings_json TEXT,
      score_changes_json TEXT, players_json TEXT, created_at TEXT
    );
    INSERT INTO matches VALUES (1, '1234', 'dahua', '[0]', '[4]',
      '[{"seat":0,"token":"old","nickname":"老玩家"}]', '2026-11-01');
    INSERT INTO matches VALUES (2, '1235', 'dahua', '[0]', '[4]', 'invalid', '2026-11-02');
  `);
  legacy.close();
  for (let index = 0; index < 2; index++) {
    const db = new GameDatabase(file);
    expect(db.listMatches('old')).toMatchObject([{ roomId: '1234', scoreChange: 4 }]);
    expect(db.listMatches('ol')).toEqual([]);
    db.close();
  }
});

describe('迁移和历史战绩', () => {
  it('原库升级时保留同名玩家、历史 JSON、积分和更新时间，迁移后重启仅接受新凭证', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'ffp-transfer-'));
    tempDirectories.push(directory);
    const file = path.join(directory, 'legacy.db');
    const legacy = new Database(file);
    legacy.exec(`
      CREATE TABLE players(token TEXT PRIMARY KEY, nickname TEXT, score INTEGER, updated_at TEXT);
      INSERT INTO players VALUES ('first-key','同名',81,'2026-01-01'), ('second-key','同名',8,'2026-02-02');
      CREATE TABLE matches(id INTEGER PRIMARY KEY, room_id TEXT, mode TEXT, rankings_json TEXT,
        score_changes_json TEXT, players_json TEXT, created_at TEXT);
      INSERT INTO matches VALUES(1,'5678','dahua','[0,1]','[4,2]',
        '[{"seat":0,"token":"first-key","nickname":"同名"},{"seat":1,"token":"second-key","nickname":"同名"}]',
        '2026-01-01');
    `);
    const original = legacy.prepare('SELECT * FROM matches').all();
    const players = legacy.prepare('SELECT * FROM players').all();
    legacy.close();
    const db = new GameDatabase(file);
    const [a, b] = db.leaderboard();
    expect(a.publicId).not.toBe(b.publicId);
    expect(db.publicStats(a.publicId)).toMatchObject({ score: 81, games: 1, firsts: 1, winRate: 1 });
    expect(db.publicStats(b.publicId)).toMatchObject({ score: 8, games: 1, firsts: 0, winRate: 0 });
    const old = db.issueTransfer('first-key');
    const current = db.issueTransfer('first-key');
    const next = 't_' + '6'.repeat(64);
    expect(() => db.bindTransfer(old.code, next)).toThrow('错误或已使用');
    expect(() => db.bindTransfer('不完整', next)).toThrow('格式错误');
    expect(db.authenticate('first-key')?.score).toBe(81);
    db.close();

    const reopened = new GameDatabase(file);
    expect(reopened.bindTransfer(current.code.toLowerCase().replace(/-/g, ' '), next)).toMatchObject({ score: 81 });
    expect(() => reopened.bindTransfer(current.code, 't_' + '5'.repeat(64))).toThrow('错误或已使用');
    reopened.close();
    const verify = new Database(file, { readonly: true });
    expect(verify.prepare('SELECT * FROM matches').all()).toEqual(original);
    expect(verify.prepare('SELECT * FROM players').all()).toEqual(players);
    expect(JSON.stringify(verify.prepare('SELECT * FROM identities').all())).not.toContain(next);
    verify.close();

    const restored = new GameDatabase(file);
    expect(restored.authenticate('first-key')).toBeUndefined();
    expect(restored.authenticate(a.publicId)).toBeUndefined();
    expect(restored.authenticate('second-key')?.score).toBe(8);
    expect(restored.authenticate(next)?.token).toBe('first-key');
    expect(restored.leaderboard()).toEqual([a, b]);
    expect(restored.stats(restored.authenticate(next)!)).toEqual(restored.publicStats(a.publicId));
    restored.close();
  });

  it('过期边界不消耗身份，过期后不能接管', () => {
    const db = new GameDatabase(':memory:');
    db.getOrCreatePlayer('old-key', '原设备');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      const { code, expiresAt } = db.issueTransfer('old-key');
      expect(expiresAt).toBe(601000);
      clock.mockReturnValue(expiresAt);
      expect(() => db.bindTransfer(code, 't_' + '2'.repeat(64))).toThrow('已过期');
      expect(db.authenticate('old-key')?.nickname).toBe('原设备');
    } finally {
      clock.mockRestore();
      db.close();
    }
  });

  it('按全部历史统计，未出完仍计局数，德州采用实际并列名次，最近十局从新到旧', () => {
    const db = new GameDatabase(':memory:');
    const modes = ['dahua', 'dapengyou', 'tribute', 'holdem'] as const;
    const change = [4, -4, 2, -2];
    for (let i = 0; i < 104; i++) {
      db.recordMatch({
        roomId: String(1000 + i), mode: modes[i % 4],
        rankings: i % 4 === 1 ? [1, 2] : i % 4 === 2 ? [2, 1, 0, 3] : [0, 1, 2, 3],
        scoreChanges: [change[i % 4]],
        players: [{ seat: 0, token: 'stats-owner', nickname: '四种玩法', rank: 2 }],
      });
    }
    const result = db.stats(db.authenticate('stats-owner')!);
    expect(result).toMatchObject({
      score: 0, games: 104, firsts: 26, winRate: 0.25,
      modes: {
        dahua: { games: 26, score: 104 }, dapengyou: { games: 26, score: -104 },
        tribute: { games: 26, score: 52 }, holdem: { games: 26, score: -52 },
      },
    });
    expect(result.recent).toHaveLength(10);
    expect(result.recent.map(r => r.rank)).toEqual([2, 3, null, 1, 2, 3, null, 1, 2, 3]);
    expect(result.recent[0]).toEqual({ mode: 'holdem', rank: 2, scoreChange: -2, createdAt: expect.any(String) });
    expect(db.stats(db.getOrCreatePlayer('no-games', '新玩家'))).toMatchObject({ winRate: 0, games: 0, recent: [] });
    db.close();
  });

  it('混合德州机器人夺冠时，并列淘汰或仅获牌桌第二的真人均不计入第一名', () => {
    const db = new GameDatabase(':memory:');
    db.getOrCreatePlayer('h1', '真人甲');
    db.getOrCreatePlayer('h2', '真人乙');
    // 场景 1：机器人夺冠，两名真人同手淘汰并列（无 tableRank 的历史数据与带 tableRank 的新数据均覆盖）
    db.recordMatch({
      roomId: '2001', mode: 'holdem', rankings: [0, 1], scoreChanges: [0, 0, 0],
      players: [
        { seat: 0, token: 'h1', nickname: '真人甲', rank: 1 },
        { seat: 1, token: 'h2', nickname: '真人乙', rank: 1 },
      ],
    });
    // 场景 2：机器人夺冠，真人甲获牌桌第 2（humanRank = 1 得 +2 分），真人乙获牌桌第 3
    db.recordMatch({
      roomId: '2002', mode: 'holdem', rankings: [0, 1], scoreChanges: [2, -2, 0],
      players: [
        { seat: 0, token: 'h1', nickname: '真人甲', rank: 1, tableRank: 2 },
        { seat: 1, token: 'h2', nickname: '真人乙', rank: 2, tableRank: 3 },
      ],
    });
    expect(db.stats(db.authenticate('h1')!)).toMatchObject({ score: 2, games: 2, firsts: 0, winRate: 0 });
    expect(db.stats(db.authenticate('h2')!)).toMatchObject({ score: -2, games: 2, firsts: 0, winRate: 0 });
    expect(db.listMatches('h1')[0]).toMatchObject({ roomId: '2002', rank: 1, scoreChange: 2 });
    // 场景 3：真人甲实际拿到牌桌第 1 名，正常计入第一名与胜率
    db.recordMatch({
      roomId: '2003', mode: 'holdem', rankings: [0, 1], scoreChanges: [2, -2, 0],
      players: [
        { seat: 0, token: 'h1', nickname: '真人甲', rank: 1 },
        { seat: 1, token: 'h2', nickname: '真人乙', rank: 2, tableRank: 3 },
      ],
    });
    expect(db.stats(db.authenticate('h1')!)).toMatchObject({ score: 4, games: 3, firsts: 1, winRate: 1 / 3 });
    expect(db.stats(db.authenticate('h2')!)).toMatchObject({ score: -4, games: 3, firsts: 0, winRate: 0 });
    db.close();
  });
});
