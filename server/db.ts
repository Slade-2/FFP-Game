import { createHash, randomBytes } from 'node:crypto';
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
  tableRank?: number;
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

export type LeaderboardPlayer = Pick<StoredPlayer, 'nickname' | 'score'> & { publicId: string };
export interface PlayerStats {
  nickname: string;
  score: number;
  games: number;
  firsts: number;
  winRate: number;
  modes: Record<RoomMode, { games: number; score: number }>;
  recent: Pick<MatchHistoryRecord, 'mode' | 'rank' | 'scoreChange' | 'createdAt'>[];
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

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
    this.ensureIdentity(token);

    return this.db.prepare(
      'SELECT token, nickname, score FROM players WHERE token = ?',
    ).get(token) as StoredPlayer;
  }

  // players.token 是旧库与历史 JSON 的关联键。迁移只更新设备凭证的摘要。
  private ensureIdentity(owner: string) {
    this.db.prepare(`
      INSERT INTO identities (owner, credential_hash) VALUES (?, ?)
      ON CONFLICT(owner) DO NOTHING
    `).run(owner, digest(owner));
  }

  authenticate(credential: unknown): StoredPlayer | undefined {
    if (typeof credential !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(credential)) return;
    return this.db.prepare(`
      SELECT token, nickname, score FROM players JOIN identities ON owner = token
      WHERE credential_hash = ?
    `).get(digest(credential)) as StoredPlayer | undefined;
  }

  issueTransfer(credential: unknown) {
    const player = this.authenticate(credential);
    if (!player) throw new Error('当前身份已失效，请重新进入大厅');
    const code = randomBytes(8).toString('hex').toUpperCase();
    const expiresAt = Date.now() + 10 * 60_000;
    this.db.prepare('UPDATE identities SET code_hash = ?, expires_at = ? WHERE owner = ?')
      .run(digest(code), expiresAt, player.token);
    return { code: code.match(/.{4}/g)!.join('-'), expiresAt };
  }

  bindTransfer(input: unknown, next: unknown): StoredPlayer {
    const code = typeof input === 'string' ? input.replace(/[\s-]/g, '').toUpperCase() : '';
    if (!/^[0-9A-F]{16}$/.test(code)) throw new Error('迁移码格式错误，请输入完整的 16 位迁移码');
    if (typeof next !== 'string' || !/^t_[0-9a-f]{64}$/.test(next)) throw new Error('新设备凭证无效');
    return this.db.transaction(() => {
      const row = this.db.prepare('SELECT owner, expires_at FROM identities WHERE code_hash = ?')
        .get(digest(code)) as { owner: string; expires_at: number } | undefined;
      if (!row) throw new Error('迁移码错误或已使用，请向原设备核对');
      if (row.expires_at <= Date.now()) throw new Error('迁移码已过期，请在原设备重新生成');
      if (this.authenticate(next)) throw new Error('请使用新的设备凭证');
      this.db.prepare(`
        UPDATE identities SET credential_hash = ?, code_hash = NULL, expires_at = NULL WHERE owner = ?
      `).run(digest(next), row.owner);
      return this.authenticate(next)!;
    }).immediate();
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
        this.ensureIdentity(player.token);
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

  leaderboard(limit = 50): LeaderboardPlayer[] {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    return this.db.prepare(`
      SELECT nickname, score, public_id AS publicId
      FROM players JOIN identities ON owner = token
      ORDER BY score DESC, updated_at ASC
      LIMIT ?
    `).all(safeLimit) as LeaderboardPlayer[];
  }

  publicStats(id: string) {
    const player = this.db.prepare(`
      SELECT token, nickname, score FROM players JOIN identities ON owner = token WHERE public_id = ?
    `).get(id) as StoredPlayer | undefined;
    return player && this.stats(player);
  }

  stats({ token, nickname, score }: StoredPlayer): PlayerStats {
    const stats: PlayerStats = {
      nickname, score, games: 0, firsts: 0, winRate: 0, recent: [],
      modes: {
        dahua: { games: 0, score: 0 }, dapengyou: { games: 0, score: 0 },
        tribute: { games: 0, score: 0 }, holdem: { games: 0, score: 0 },
      },
    };
    for (const { record: { mode, rank, scoreChange, createdAt }, first } of this.entries(token, -1)) {
      if (!Object.hasOwn(stats.modes, mode)) continue;
      stats.games++;
      if (first) stats.firsts++;
      stats.modes[mode].games++;
      stats.modes[mode].score += scoreChange;
      if (stats.recent.length < 10) stats.recent.push({ mode, rank, scoreChange, createdAt });
    }
    stats.winRate = stats.games ? stats.firsts / stats.games : 0;
    return stats;
  }

  listMatches(token: string, limit = 30): MatchHistoryRecord[] {
    return [...this.entries(token, Math.max(1, Math.min(100, Math.floor(limit))))].map(entry => entry.record);
  }

  private *entries(token: string, limit: number): Generator<{ record: MatchHistoryRecord; first: boolean }> {
    const rows = this.db.prepare(`
      SELECT
        id, room_id, mode, rankings_json, score_changes_json, players_json, created_at
      FROM match_members JOIN matches ON match_id = id
      WHERE token = ?
      ORDER BY match_id DESC
      LIMIT ?
    `).iterate(token, limit) as Iterable<MatchRow>;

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
        const ownRank = rankOf(own);
        // 混合德州机器人夺冠时（tableRank > 1 或多名真人并列 rank = 1），真人不计入第一名。
        const first = ownRank === 1 && (
          row.mode !== 'holdem'
          || (players.filter(p => rankOf(p) === 1).length === 1 && (own.tableRank === undefined || own.tableRank === 1))
        );
        yield {
          first,
          record: {
            id: row.id,
            roomId: row.room_id,
            mode: row.mode,
            createdAt: row.created_at,
            ...(row.mode === 'holdem' ? { playerCount: players.length } : {}),
            rank: ownRank,
            scoreChange: scoreChanges[own.seat] ?? 0,
            rankings,
            scoreChanges,
            players: players.map((player) => ({
              seat: player.seat,
              nickname: player.nickname,
              rank: rankOf(player),
              scoreChange: scoreChanges[player.seat] ?? 0,
            })),
          },
        };
      } catch {
        continue;
      }
    }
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

      CREATE TABLE IF NOT EXISTS identities (
        owner TEXT PRIMARY KEY REFERENCES players(token),
        public_id TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(16)))),
        credential_hash TEXT NOT NULL UNIQUE,
        code_hash TEXT UNIQUE,
        expires_at INTEGER
      );
    `);

    // 旧版成员存在 JSON 中。仅首次升级回填，建表和导入要么一起成功，要么一起回滚。
    this.db.transaction(() => {
      const missing = this.db.prepare(`
        SELECT token FROM players LEFT JOIN identities ON owner = token WHERE owner IS NULL
      `).all() as { token: string }[];
      for (const { token } of missing) this.ensureIdentity(token);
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
