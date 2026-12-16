import { mkdirSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { RoomMode } from './game';

export interface StoredPlayer {
  token: string;
  nickname: string;
  score: number;
}

export interface MatchPlayer extends Pick<StoredPlayer, 'token' | 'nickname'> {
  score?: number;
  seat: number;
  rank?: number;
}

export interface MatchRecord {
  roomId: string;
  mode: RoomMode;
  rankings: number[];
  scoreChanges: number[];
  players: MatchPlayer[];
}

export interface MatchHistoryDetailPlayer {
  seat: number;
  nickname: string;
  rank: number | null;
  scoreChange: number;
}

export interface MatchHistoryRecord {
  id: number;
  roomId: string;
  mode: RoomMode;
  playerCount?: number;
  createdAt: string;
  rank: number | null;
  scoreChange: number;
  rankings: number[];
  scoreChanges: number[];
  players: MatchHistoryDetailPlayer[];
}

interface PlayerRow {
  token: string;
  nickname: string;
  score: number;
}

interface MatchRow {
  id: number;
  room_id: string;
  mode: RoomMode;
  rankings_json: string;
  score_changes_json: string;
  players_json: string;
  created_at: string;
}

export class GameDatabase {
  private readonly db: InstanceType<typeof Database>;

  constructor(filePath = path.resolve(process.cwd(), 'data/ffp.db')) {
    if (filePath !== ':memory:') {
      mkdirSync(path.dirname(filePath), { recursive: true });
    }
    this.db = new Database(filePath);
    if (filePath !== ':memory:') {
      this.db.pragma('journal_mode = WAL');
    }
    this.migrate();
  }

  getOrCreatePlayer(token: string, nickname: string): StoredPlayer {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO players (token, nickname, score, updated_at)
      VALUES (?, ?, 0, ?)
      ON CONFLICT(token) DO UPDATE SET
        nickname = excluded.nickname,
        updated_at = excluded.updated_at
    `).run(token, nickname, now);

    return this.db.prepare(
      'SELECT token, nickname, score FROM players WHERE token = ?',
    ).get(token) as StoredPlayer;
  }

  recordMatch(record: MatchRecord): StoredPlayer[] {
    const now = new Date().toISOString();
    const updatePlayer = this.db.prepare(`
      INSERT INTO players (token, nickname, score, updated_at)
      VALUES (@token, @nickname, @change, @updatedAt)
      ON CONFLICT(token) DO UPDATE SET
        nickname = excluded.nickname,
        score = players.score + excluded.score,
        updated_at = excluded.updated_at
    `);
    const selectPlayer = this.db.prepare(
      'SELECT token, nickname, score FROM players WHERE token = ?',
    );
    const insertMatch = this.db.prepare(`
      INSERT INTO matches (
        room_id, mode, rankings_json, score_changes_json, players_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `);

    const insertMember = this.db.prepare(
      'INSERT INTO match_members (token, match_id) VALUES (?, ?)',
    );
    const transaction = this.db.transaction(() => {
      const totals: StoredPlayer[] = [];
      for (const player of record.players) {
        updatePlayer.run({
          token: player.token,
          nickname: player.nickname,
          change: record.scoreChanges[player.seat] ?? 0,
          updatedAt: now,
        });
        totals.push(selectPlayer.get(player.token) as StoredPlayer);
      }
      const match = insertMatch.run(
        record.roomId,
        record.mode,
        JSON.stringify(record.rankings),
        JSON.stringify(record.scoreChanges),
        JSON.stringify(record.players),
        now,
      );
      for (const player of record.players) {
        insertMember.run(player.token, match.lastInsertRowid);
      }
      return totals;
    });

    return transaction();
  }

  leaderboard(limit = 50): Pick<StoredPlayer, 'nickname' | 'score'>[] {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    return this.db.prepare(`
      SELECT nickname, score
      FROM players
      ORDER BY score DESC, updated_at ASC
      LIMIT ?
    `).all(safeLimit) as Pick<StoredPlayer, 'nickname' | 'score'>[];
  }

  listMatches(token: string, limit = 30): MatchHistoryRecord[] {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const rows = this.db.prepare(`
      SELECT
        id, room_id, mode, rankings_json, score_changes_json, players_json, created_at
      FROM match_members JOIN matches ON match_id = id
      WHERE token = ?
      ORDER BY match_id DESC
      LIMIT ?
    `).all(token, safeLimit) as MatchRow[];

    const records: MatchHistoryRecord[] = [];
    for (const row of rows) {
      try {
        const rankings = JSON.parse(row.rankings_json) as number[];
        const scoreChanges = JSON.parse(row.score_changes_json) as number[];
        const players = JSON.parse(row.players_json) as MatchPlayer[];
        const own = players.find((player) => player.token === token);
        if (!own) {
          continue;
        }
        // 德州同手淘汰可能并列，不能用排序数组的下标还原真实名次。
        const rankOf = (player: MatchPlayer) => row.mode === 'holdem'
          ? player.rank ?? null : rankings.indexOf(player.seat) + 1 || null;
        records.push({
          id: row.id,
          roomId: row.room_id,
          mode: row.mode,
          createdAt: row.created_at,
          ...(row.mode === 'holdem' ? { playerCount: players.length } : {}),
          rank: rankOf(own),
          scoreChange: scoreChanges[own.seat] ?? 0,
          rankings,
          scoreChanges,
          players: players.map((player) => ({
            seat: player.seat,
            nickname: player.nickname,
            rank: rankOf(player),
            scoreChange: scoreChanges[player.seat] ?? 0,
          })),
        });
      } catch {
        continue;
      }
    }
    return records;
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS players (
        token TEXT PRIMARY KEY,
        nickname TEXT NOT NULL,
        score INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS matches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        room_id TEXT NOT NULL,
        mode TEXT NOT NULL,
        rankings_json TEXT NOT NULL,
        score_changes_json TEXT NOT NULL,
        players_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_players_score
      ON players(score DESC);
    `);

    // 旧版成员存在 JSON 中。仅首次升级回填，建表和导入要么一起成功，要么一起回滚。
    this.db.transaction(() => {
      if (this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'match_members'").get()) return;
      this.db.exec(`
        CREATE TABLE match_members (
          token TEXT NOT NULL,
          match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
          PRIMARY KEY (token, match_id)
        ) WITHOUT ROWID;
        INSERT OR IGNORE INTO match_members (token, match_id)
        SELECT json_extract(member.value, '$.token'), matches.id
        FROM matches, json_each(
          CASE WHEN json_valid(players_json) THEN players_json ELSE '[]' END
        ) AS member
        WHERE member.type = 'object';
      `);
    }).immediate();
  }
}
