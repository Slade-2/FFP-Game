import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { RoomMode } from './game';
import {
  DEFAULT_REPLAY_BUDGET_BYTES,
  decompressReplayChunk,
  isValidReplayId,
  MAX_CHUNK_RAW_BYTES,
  MAX_REPLAY_ARCHIVE_BYTES,
  MAX_REPLAY_RAW_BYTES,
  REPLAY_RETENTION_LIMIT,
  REPLAY_ROW_OVERHEAD_BYTES,
  REPLAY_SCHEMA_VERSION,
  sanitizeCatalog,
  sanitizeMeta,
  type ReplayArchiveInput,
  type ReplayChunkPayload,
  type ReplayDetailPayload,
  type ReplayListItem,
  type ReplayMemberSummary,
} from './replay';
import type { RoomKind } from './room';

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

export interface GameDatabaseOptions {
  replayBudgetBytes?: number;
}

export type ArchiveReplayResult =
  | { ok: true; replayId: string; totalBytes: number; reclaimedReplays: number }
  | { ok: false; reason: string };

export type ReplayDetailLookup =
  | { status: 'ok'; detail: ReplayDetailPayload }
  | { status: 'not_found' }
  | { status: 'corrupt' }
  | { status: 'disabled' };

export type ReplayChunkLookup =
  | { status: 'ok'; chunk: ReplayChunkPayload }
  | { status: 'not_found' }
  | { status: 'corrupt' }
  | { status: 'disabled' };

class ReplayArchiveAbort extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

export class GameDatabase {
  private readonly db: InstanceType<typeof Database>;
  private readonly replayBudgetBytes: number;
  private replayEnabled = false;
  private replayLogicalBytes = 0;

  constructor(filePath = path.resolve(process.cwd(), 'data/ffp.db'), options: GameDatabaseOptions = {}) {
    if (filePath !== ':memory:') {
      mkdirSync(path.dirname(filePath), { recursive: true });
    }
    this.replayBudgetBytes = options.replayBudgetBytes ?? DEFAULT_REPLAY_BUDGET_BYTES;
    this.db = new Database(filePath);
    if (filePath !== ':memory:') {
      this.db.pragma('journal_mode = WAL');
    }
    this.db.pragma('foreign_keys = ON');
    this.migrate();
    this.migrateReplays();
  }

  isReplayEnabled(): boolean {
    return this.replayEnabled;
  }

  getReplayLogicalBytes(): number {
    return this.replayLogicalBytes;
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
    return this.recordMatchWithId(record).totals;
  }

  recordMatchWithId(record: MatchRecord): { matchId: number; totals: StoredPlayer[] } {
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
      return { matchId: Number(match.lastInsertRowid), totals };
    });

    return transaction();
  }

  archiveReplay(archive: ReplayArchiveInput): ArchiveReplayResult {
    if (!this.replayEnabled) return { ok: false, reason: 'disabled' };
    try {
      const meta = sanitizeMeta(archive.meta);
      const catalog = sanitizeCatalog(archive.catalog);
      if (meta.schemaVersion !== REPLAY_SCHEMA_VERSION) return { ok: false, reason: 'unsupported-version' };
      if (!archive.members.length) return { ok: false, reason: 'no-human-members' };
      if (meta.scored && archive.matchId === null) return { ok: false, reason: 'missing-match-id' };
      if (!meta.scored && archive.matchId !== null) return { ok: false, reason: 'unexpected-match-id' };
      if (archive.rawBytes > MAX_REPLAY_RAW_BYTES) return { ok: false, reason: 'raw-limit-exceeded' };
      if (archive.totalBytes > MAX_REPLAY_ARCHIVE_BYTES) return { ok: false, reason: 'archive-limit-exceeded' };
      if (archive.chunks.length !== catalog.chunks.length) return { ok: false, reason: 'chunk-count-mismatch' };

      const ownerSet = new Set<string>();
      const seatSet = new Set<number>();
      for (const member of archive.members) {
        if (!member.owner || ownerSet.has(member.owner) || seatSet.has(member.seat)) {
          return { ok: false, reason: 'duplicate-member' };
        }
        ownerSet.add(member.owner);
        seatSet.add(member.seat);
      }

      let compressedSum = 0;
      for (let i = 0; i < archive.chunks.length; i++) {
        const chunk = archive.chunks[i];
        const index = catalog.chunks[i];
        if (
          chunk.part !== i
          || chunk.startSeq !== index.startSeq
          || chunk.endSeq !== index.endSeq
          || chunk.frameCount !== index.frameCount
          || chunk.rawBytes > MAX_CHUNK_RAW_BYTES
          || chunk.compressedBytes !== chunk.payload.length
        ) {
          return { ok: false, reason: 'chunk-integrity-mismatch' };
        }
        compressedSum += chunk.compressedBytes;
      }

      const metaJson = archive.metaJson;
      const catalogJson = archive.catalogJson;
      const computedBytes = Buffer.byteLength(metaJson, 'utf8') + Buffer.byteLength(catalogJson, 'utf8') + compressedSum;
      if (computedBytes > MAX_REPLAY_ARCHIVE_BYTES) return { ok: false, reason: 'archive-limit-exceeded' };

      const now = new Date().toISOString();
      const selectIdentity = this.db.prepare('SELECT public_id FROM identities WHERE owner = ?');
      const selectMatchMembers = this.db.prepare('SELECT token FROM match_members WHERE match_id = ?');
      const insertReplay = this.db.prepare(`
        INSERT INTO replays (
          replay_id, match_id, mode, room_kind, scored, finished_at,
          schema_version, frame_count, meta_json, catalog_json, total_bytes, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertChunk = this.db.prepare(`
        INSERT INTO replay_chunks (
          replay_pk, part, start_seq, end_seq, raw_bytes, compressed_bytes, payload
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      const insertReplayMember = this.db.prepare(`
        INSERT INTO replay_members (identity_id, replay_pk, seat, summary_json)
        VALUES (?, ?, ?, ?)
      `);
      const selectOverflow = this.db.prepare(`
        SELECT replay_pk FROM replay_members
        WHERE identity_id = ?
        ORDER BY replay_pk DESC
        LIMIT -1 OFFSET ?
      `);
      const deleteMember = this.db.prepare(`
        DELETE FROM replay_members WHERE identity_id = ? AND replay_pk = ?
      `);
      const hasAnyMember = this.db.prepare(`
        SELECT 1 FROM replay_members WHERE replay_pk = ? LIMIT 1
      `);
      const selectReplayBytes = this.db.prepare(`
        SELECT total_bytes FROM replays WHERE id = ?
      `);
      const deleteReplay = this.db.prepare(`
        DELETE FROM replays WHERE id = ?
      `);

      const outcome = this.db.transaction(() => {
        if (archive.matchId !== null) {
          const matchOwners = (selectMatchMembers.all(archive.matchId) as { token: string }[]).map(row => row.token);
          if (matchOwners.length !== ownerSet.size || matchOwners.some(owner => !ownerSet.has(owner))) {
            throw new ReplayArchiveAbort('match-members-mismatch');
          }
        }

        const resolvedMembers: { identityId: string; seat: number; summaryJson: string }[] = [];
        for (const member of archive.members) {
          const row = selectIdentity.get(member.owner) as { public_id: string } | undefined;
          if (!row) throw new ReplayArchiveAbort('missing-identity');
          const summary: Omit<ReplayMemberSummary, 'playerCount'> = {
            rank: member.summary.rank,
            scoreChange: member.summary.scoreChange,
            ...(member.summary.humanRank !== undefined ? { humanRank: member.summary.humanRank } : {}),
          };
          resolvedMembers.push({
            identityId: row.public_id,
            seat: member.seat,
            summaryJson: JSON.stringify(summary),
          });
        }

        const inserted = insertReplay.run(
          meta.replayId,
          archive.matchId,
          meta.mode,
          meta.roomKind,
          meta.scored ? 1 : 0,
          meta.finishedAt,
          meta.schemaVersion,
          catalog.totalFrames,
          metaJson,
          catalogJson,
          computedBytes,
          now,
        );
        const replayPk = Number(inserted.lastInsertRowid);

        for (const chunk of archive.chunks) {
          insertChunk.run(
            replayPk,
            chunk.part,
            chunk.startSeq,
            chunk.endSeq,
            chunk.rawBytes,
            chunk.compressedBytes,
            chunk.payload,
          );
        }

        for (const member of resolvedMembers) {
          insertReplayMember.run(member.identityId, replayPk, member.seat, member.summaryJson);
        }

        const evictedPks = new Set<number>();
        for (const member of resolvedMembers) {
          const overflow = selectOverflow.all(member.identityId, REPLAY_RETENTION_LIMIT) as { replay_pk: number }[];
          for (const row of overflow) {
            deleteMember.run(member.identityId, row.replay_pk);
            evictedPks.add(row.replay_pk);
          }
        }

        let reclaimedBytes = 0;
        let reclaimedReplays = 0;
        for (const pk of evictedPks) {
          if (hasAnyMember.get(pk)) continue;
          const row = selectReplayBytes.get(pk) as { total_bytes: number } | undefined;
          if (!row) continue;
          deleteReplay.run(pk);
          reclaimedBytes += row.total_bytes + REPLAY_ROW_OVERHEAD_BYTES;
          reclaimedReplays += 1;
        }

        const addedBytes = computedBytes + REPLAY_ROW_OVERHEAD_BYTES;
        const projected = this.replayLogicalBytes + addedBytes - reclaimedBytes;
        if (projected > this.replayBudgetBytes) {
          throw new ReplayArchiveAbort('budget-exceeded');
        }

        return { projected, reclaimedReplays };
      }).immediate();

      this.replayLogicalBytes = Math.max(0, outcome.projected);
      return {
        ok: true,
        replayId: meta.replayId,
        totalBytes: computedBytes,
        reclaimedReplays: outcome.reclaimedReplays,
      };
    } catch (error) {
      if (error instanceof ReplayArchiveAbort) {
        return { ok: false, reason: error.reason };
      }
      return { ok: false, reason: 'storage-error' };
    }
  }

  listReplays(owner: string): ReplayListItem[] {
    if (!this.replayEnabled) return [];
    const rows = this.db.prepare(`
      SELECT
        r.replay_id,
        r.match_id,
        r.mode,
        r.room_kind,
        r.scored,
        r.finished_at,
        r.frame_count,
        rm.seat,
        rm.summary_json,
        json_array_length(r.meta_json, '$.seats') AS player_count
      FROM identities i
      JOIN replay_members rm ON rm.identity_id = i.public_id
      JOIN replays r ON r.id = rm.replay_pk
      WHERE i.owner = ?
        AND (
          r.scored = 0
          OR (
            r.match_id IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM match_members mm
              WHERE mm.match_id = r.match_id AND mm.token = i.owner
            )
          )
        )
      ORDER BY rm.replay_pk DESC
      LIMIT ?
    `).all(owner, REPLAY_RETENTION_LIMIT) as {
      replay_id: string;
      match_id: number | null;
      mode: RoomMode;
      room_kind: RoomKind;
      scored: number;
      finished_at: number;
      frame_count: number;
      seat: number;
      summary_json: string;
      player_count: number;
    }[];

    const items: ReplayListItem[] = [];
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.summary_json) as Partial<ReplayMemberSummary>;
        const rank = typeof parsed.rank === 'number' && Number.isInteger(parsed.rank) ? parsed.rank : null;
        const scoreChange = typeof parsed.scoreChange === 'number' && Number.isFinite(parsed.scoreChange)
          ? parsed.scoreChange
          : 0;
        const item: ReplayListItem = {
          replayId: row.replay_id,
          matchId: row.match_id,
          mode: row.mode,
          roomKind: row.room_kind,
          scored: row.scored === 1,
          finishedAt: row.finished_at,
          frameCount: row.frame_count,
          seat: row.seat,
          rank,
          scoreChange,
          playerCount: Number.isInteger(row.player_count) ? row.player_count : 4,
        };
        if (parsed.humanRank !== undefined) {
          item.humanRank = typeof parsed.humanRank === 'number' && Number.isInteger(parsed.humanRank)
            ? parsed.humanRank
            : null;
        }
        items.push(item);
      } catch {
        continue;
      }
    }
    return items;
  }

  hasReplayAccess(owner: string, replayId: string): boolean {
    if (!this.replayEnabled || !isValidReplayId(replayId)) return false;
    const row = this.db.prepare(`
      SELECT 1
      FROM identities i
      JOIN replay_members rm ON rm.identity_id = i.public_id
      JOIN replays r ON r.id = rm.replay_pk
      WHERE i.owner = ?
        AND r.replay_id = ?
        AND (
          r.scored = 0
          OR (
            r.match_id IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM match_members mm
              WHERE mm.match_id = r.match_id AND mm.token = i.owner
            )
          )
        )
      LIMIT 1
    `).get(owner, replayId);
    return Boolean(row);
  }

  getReplayDetail(owner: string, replayId: string): ReplayDetailLookup {
    if (!this.replayEnabled) return { status: 'disabled' };
    if (!isValidReplayId(replayId)) return { status: 'not_found' };
    const row = this.db.prepare(`
      SELECT
        r.replay_id,
        r.schema_version,
        r.frame_count,
        r.meta_json,
        r.catalog_json,
        rm.seat
      FROM identities i
      JOIN replay_members rm ON rm.identity_id = i.public_id
      JOIN replays r ON r.id = rm.replay_pk
      WHERE i.owner = ?
        AND r.replay_id = ?
        AND (
          r.scored = 0
          OR (
            r.match_id IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM match_members mm
              WHERE mm.match_id = r.match_id AND mm.token = i.owner
            )
          )
        )
      LIMIT 1
    `).get(owner, replayId) as {
      replay_id: string;
      schema_version: number;
      frame_count: number;
      meta_json: string;
      catalog_json: string;
      seat: number;
    } | undefined;

    if (!row) return { status: 'not_found' };
    if (row.schema_version !== REPLAY_SCHEMA_VERSION) return { status: 'corrupt' };
    try {
      const meta = sanitizeMeta(JSON.parse(row.meta_json));
      const catalog = sanitizeCatalog(JSON.parse(row.catalog_json));
      if (meta.replayId !== row.replay_id || catalog.totalFrames !== row.frame_count) {
        return { status: 'corrupt' };
      }
      return {
        status: 'ok',
        detail: {
          schemaVersion: REPLAY_SCHEMA_VERSION,
          replayId: row.replay_id,
          mySeat: row.seat,
          meta,
          totalFrames: catalog.totalFrames,
          chunks: catalog.chunks,
          nodes: catalog.nodes,
        },
      };
    } catch {
      return { status: 'corrupt' };
    }
  }

  getReplayChunk(owner: string, replayId: string, part: number): ReplayChunkLookup {
    if (!this.replayEnabled) return { status: 'disabled' };
    if (!isValidReplayId(replayId) || !Number.isInteger(part) || part < 0) return { status: 'not_found' };
    const row = this.db.prepare(`
      SELECT
        r.replay_id,
        r.mode,
        r.schema_version,
        rc.part,
        rc.start_seq,
        rc.end_seq,
        rc.payload
      FROM identities i
      JOIN replay_members rm ON rm.identity_id = i.public_id
      JOIN replays r ON r.id = rm.replay_pk
      JOIN replay_chunks rc ON rc.replay_pk = r.id AND rc.part = ?
      WHERE i.owner = ?
        AND r.replay_id = ?
        AND (
          r.scored = 0
          OR (
            r.match_id IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM match_members mm
              WHERE mm.match_id = r.match_id AND mm.token = i.owner
            )
          )
        )
      LIMIT 1
    `).get(part, owner, replayId) as {
      replay_id: string;
      mode: RoomMode;
      schema_version: number;
      part: number;
      start_seq: number;
      end_seq: number;
      payload: Buffer;
    } | undefined;

    if (!row) return { status: 'not_found' };
    if (row.schema_version !== REPLAY_SCHEMA_VERSION) return { status: 'corrupt' };
    try {
      const expectedKind = row.mode === 'holdem' ? 'holdem' : 'four-player';
      const frames = decompressReplayChunk(row.payload, row.start_seq, row.end_seq, expectedKind);
      return {
        status: 'ok',
        chunk: {
          replayId: row.replay_id,
          part: row.part,
          startSeq: row.start_seq,
          endSeq: row.end_seq,
          frames,
        },
      };
    } catch {
      return { status: 'corrupt' };
    }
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

  private migrateReplays(): void {
    try {
      const total = this.db.transaction(() => {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS replays (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            replay_id TEXT NOT NULL UNIQUE,
            match_id INTEGER UNIQUE REFERENCES matches(id) ON DELETE SET NULL,
            mode TEXT NOT NULL,
            room_kind TEXT NOT NULL,
            scored INTEGER NOT NULL,
            finished_at INTEGER NOT NULL,
            schema_version INTEGER NOT NULL,
            frame_count INTEGER NOT NULL,
            meta_json TEXT NOT NULL,
            catalog_json TEXT NOT NULL,
            total_bytes INTEGER NOT NULL,
            created_at TEXT NOT NULL
          );

          CREATE INDEX IF NOT EXISTS idx_replays_finished
          ON replays(finished_at DESC, id DESC);

          CREATE TABLE IF NOT EXISTS replay_members (
            identity_id TEXT NOT NULL REFERENCES identities(public_id),
            replay_pk INTEGER NOT NULL REFERENCES replays(id) ON DELETE CASCADE,
            seat INTEGER NOT NULL,
            summary_json TEXT NOT NULL,
            PRIMARY KEY (identity_id, replay_pk)
          ) WITHOUT ROWID;

          CREATE UNIQUE INDEX IF NOT EXISTS idx_replay_members_replay_seat
          ON replay_members(replay_pk, seat);

          CREATE TABLE IF NOT EXISTS replay_chunks (
            replay_pk INTEGER NOT NULL REFERENCES replays(id) ON DELETE CASCADE,
            part INTEGER NOT NULL,
            start_seq INTEGER NOT NULL,
            end_seq INTEGER NOT NULL,
            raw_bytes INTEGER NOT NULL,
            compressed_bytes INTEGER NOT NULL,
            payload BLOB NOT NULL,
            PRIMARY KEY (replay_pk, part)
          ) WITHOUT ROWID;
        `);
        const tables = this.db.prepare(`
          SELECT name FROM sqlite_master
          WHERE type = 'table' AND name IN ('replays', 'replay_members', 'replay_chunks')
        `).all() as { name: string }[];
        if (tables.length !== 3) throw new Error('replay tables incomplete');
        const row = this.db.prepare(
          'SELECT COALESCE(SUM(total_bytes + ?), 0) AS total FROM replays',
        ).get(REPLAY_ROW_OVERHEAD_BYTES) as { total: number };
        return Number(row.total) || 0;
      }).immediate();

      const fkViolations = [
        ...(this.db.pragma('foreign_key_check(replays)') as unknown[]),
        ...(this.db.pragma('foreign_key_check(replay_members)') as unknown[]),
        ...(this.db.pragma('foreign_key_check(replay_chunks)') as unknown[]),
      ];
      if (fkViolations.length > 0) throw new Error('replay foreign key check failed');

      this.replayLogicalBytes = total;
      this.replayEnabled = true;
    } catch {
      this.replayEnabled = false;
      this.replayLogicalBytes = 0;
      console.warn('[replay] schema migration failed; replay storage disabled while core tables remain active');
    }
  }
}
