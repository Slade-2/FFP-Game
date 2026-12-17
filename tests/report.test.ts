import { describe, expect, it } from 'vitest';
import { reportKey, tableReport, tournamentReport } from '../client/src/report';
import type { GameOver, RoomState } from '../client/src/types';

const players = [0, 1, 2, 3].map(seat => ({
  nickname: '玩家' + seat, seat, score: 3, connected: true, ready: true, token: 'private-' + seat,
}));
const room: RoomState = { roomId: '3467', mode: 'dahua', kind: 'normal', phase: 'over', hostSeat: 0, players };
const game: GameOver = {
  finishedAt: 1750000000000, lastPlay: { seat: 0, cards: [{ r: 0, s: 0 }], type: 'SINGLE' },
  nextTribute: null, remainingHands: [[], [], [{ r: 1, s: 1 }], []],
  rankings: [3, 0, 1, 2], rankedCount: 2, scoreChanges: [4, -4, -4, 4],
  totals: players,
};

describe('结算战报', () => {
  it.each(['dahua', 'dapengyou', 'tribute'] as const)('%s 按座位取分，未出完不补名次，不带房号、凭证或手牌', mode => {
    const report = tableReport({ ...room, mode, players: players.slice(1) }, game);
    expect(report).toMatchObject({ mode, finishedAt: game.finishedAt, practice: false });
    expect(report.rows.map(p => [p.rank, p.name, p.change])).toEqual([
      [1, '玩家3', 4], [2, '玩家0', 4], [null, '玩家1', -4], [null, '玩家2', -4],
    ]);
    expect(JSON.stringify(report)).not.toMatch(/3467|token|private|cards|Hands/);
  });

  it('德州保留并列、机器人身份、真人名次和实际计分，单真人或测试房标为练习', () => {
    const result = players.map(({ nickname, seat }) => ({
      seat, nickname, rank: [1, 2, 2, 4][seat], scoreChange: [0, 2, 2, -4][seat],
      isBot: seat === 0, ...(seat ? { humanRank: [0, 1, 1, 3][seat] } : {}),
    }));
    const table = { ...room, mode: 'holdem' as const };
    const report = tournamentReport(table, result, 1500);
    expect(report).toMatchObject({ mode: 'holdem', finishedAt: 1500, practice: false });
    expect(report.rows.map(p => [p.rank, p.change, p.humanRank])).toEqual([
      [1, 0, undefined], [2, 2, 1], [2, 2, 1], [4, -4, 3],
    ]);
    expect(report.rows[0].bot).toBe(true);
    expect(tournamentReport(table, result.slice(0, 2), 1500).practice).toBe(true);
    expect(tournamentReport({ ...table, kind: 'test' }, result, 1500).practice).toBe(true);
  });

  it('四种玩法跨局变化都会更新 reportKey，结算页真人离桌不误触发缓存重置', () => {
    for (const mode of ['dahua', 'dapengyou', 'tribute'] as const) {
      const fullPlayers = players.map(p => ({ ...p, isBot: false }));
      const beforeLeave = tableReport({ ...room, mode, players: fullPlayers }, game);
      const afterLeave = tableReport({ ...room, mode, players: fullPlayers.slice(1) }, game);
      expect(reportKey(beforeLeave)).toBe(reportKey(afterLeave));
      const nextMatch = tableReport({ ...room, mode, players: fullPlayers }, {
        ...game, finishedAt: game.finishedAt! + 60_000, scoreChanges: [-4, 4, 4, -4],
      });
      expect(reportKey(nextMatch)).not.toBe(reportKey(beforeLeave));
    }
    const holdemRoom = { ...room, mode: 'holdem' as const };
    const first = tournamentReport(holdemRoom, players.slice(0, 2).map(({ seat, nickname }) => ({
      seat, nickname, rank: seat + 1, scoreChange: seat === 0 ? 2 : -2,
    })), 1000);
    const second = tournamentReport(holdemRoom, players.slice(0, 2).map(({ seat, nickname }) => ({
      seat, nickname, rank: 2 - seat, scoreChange: seat === 1 ? 2 : -2,
    })), 2000);
    expect(reportKey(second)).not.toBe(reportKey(first));
  });
});
