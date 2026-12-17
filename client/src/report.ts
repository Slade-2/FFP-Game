import type { TournamentResult } from '../../server/holdem';
import type { GameMode, GameOver, RoomState } from './types';
import { modeNames, signed } from './cards';

interface ReportRow {
  seat: number;
  name: string;
  rank: number | null;
  change: number;
  bot?: boolean;
  humanRank?: number;
}

export interface Report {
  mode: GameMode;
  finishedAt: number;
  practice: boolean;
  rows: ReportRow[];
}

export function reportKey(report: Report): string {
  return JSON.stringify(report);
}

// 只取结算名次、分数与显示名称。未出完的座位不能按排列下标补名次。
export function tableReport(room: RoomState, result: GameOver): Report {
  return {
    mode: room.mode,
    finishedAt: result.finishedAt ?? Date.now(),
    practice: room.kind === 'test' || room.players.some(p => p.isBot),
    rows: result.rankings.map((seat, i) => {
      const player = room.players.find(p => p.seat === seat);
      return {
        seat, name: result.totals?.find(row => row.seat === seat)?.nickname ?? player?.nickname ?? '已离开',
        rank: i < result.rankedCount ? i + 1 : null,
        change: result.scoreChanges?.[seat] ?? 0,
        bot: player?.isBot ? true : undefined,
      };
    }),
  };
}

export function tournamentReport(room: RoomState, result: TournamentResult, finishedAt: number): Report {
  return {
    mode: 'holdem',
    finishedAt,
    practice: room.kind === 'test' || result.filter(p => !p.isBot).length < 2,
    rows: result.map(({ seat, nickname, rank, scoreChange, isBot, humanRank }) => ({
      seat, name: nickname, rank, change: scoreChange,
      ...(isBot ? { bot: true } : {}),
      ...(humanRank !== undefined ? { humanRank } : {}),
    })),
  };
}

export function renderReport(report: Report, avatars: HTMLImageElement): Promise<Blob> {
  const canvas = document.createElement('canvas');
  const width = 480;
  const height = 242 + report.rows.length * 68;
  canvas.width = width * 2;
  canvas.height = height * 2;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(2, 2);
  const gold = '#f5d695';
  const ink = '#123e36';
  const muted = '#726145';
  const red = '#b73321';
  const felt = ctx.createLinearGradient(0, 0, width, height);
  felt.addColorStop(0, '#15604e');
  felt.addColorStop(1, '#022824');
  ctx.fillStyle = felt;
  ctx.fillRect(0, 0, width, height);
  // 与大厅同样的金线和扇形水波底纹。
  ctx.strokeStyle = 'rgba(246,209,139,.085)';
  for (let y = 0; y < height + 36; y += 18) {
    for (let x = y % 36 ? 0 : 36; x < width + 36; x += 72) {
      for (let r = 6; r <= 36; r += 6) {
        ctx.beginPath();
        ctx.arc(x, y, r, Math.PI, 2 * Math.PI);
        ctx.stroke();
      }
    }
  }
  ctx.strokeStyle = gold;
  for (const inset of [10, 14]) ctx.strokeRect(inset, inset, width - inset * 2, height - inset * 2);
  ctx.textBaseline = 'middle';
  function text(label: string, x: number, y: number, size: number, color: string,
    align: CanvasTextAlign = 'center', maxWidth = 400, font = '"PingFang SC", "Microsoft YaHei", sans-serif') {
    ctx.font = '600 ' + size + 'px ' + font;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(label, x, y, maxWidth);
  }
  text('♠   好 友 战 报   ♥', 240, 40, 16, gold);
  text(modeNames[report.mode], 240, 83, 40, '#fff7dd', 'center', 388, '"Ma Shan Zheng", "Kaiti SC", KaiTi, serif');
  const date = new Date(report.finishedAt);
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = date.getFullYear() + '.' + pad(date.getMonth() + 1) + '.' + pad(date.getDate())
    + '   ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
  text(stamp, 240, 122, 15, gold);
  ctx.fillStyle = '#fff7e4';
  ctx.fillRect(28, 146, 424, height - 208);
  ctx.strokeStyle = '#cead72';
  ctx.strokeRect(33, 151, 414, height - 218);
  text('名次', 68, 169, 13, muted);
  text('玩家', 152, 169, 13, muted, 'left');
  text('本局积分', 423, 169, 13, muted, 'right');
  for (const [i, row] of report.rows.entries()) {
    const y = 218 + i * 68;
    if (row.rank === 1) {
      ctx.fillStyle = '#f9e6b9';
      ctx.fillRect(34, y - 34, 412, 68);
    }
    ctx.fillStyle = '#dfcca4';
    ctx.fillRect(44, y - 34, 392, 1);
    text(row.rank ? String(row.rank) : '未出完', 68, y, row.rank ? 25 : 13, row.rank === 1 ? red : muted);
    ctx.save();
    ctx.beginPath();
    ctx.arc(118, y, 21, 0, 2 * Math.PI);
    ctx.clip();
    const index = [0, 1, 2, 3, 1, 2][row.seat];
    const size = avatars.naturalWidth / 2;
    if (row.seat === 4) ctx.filter = 'hue-rotate(95deg)';
    if (row.seat === 5) ctx.filter = 'hue-rotate(-55deg)';
    ctx.drawImage(avatars, index % 2 * size, Math.floor(index / 2) * size, size, size, 97, y - 21, 42, 42);
    ctx.restore();
    ctx.stroke();
    const tied = report.rows.some(other => other !== row && row.rank && other.rank === row.rank);
    const parts: string[] = [];
    if (row.bot) parts.push('机器人');
    if (report.mode === 'holdem' && row.rank === 1) parts.push('冠军');
    else if (tied) parts.push('并列');
    if (!row.bot && row.humanRank) parts.push('真人第 ' + row.humanRank);
    const note = parts.join(' · ');
    text(row.name, 152, y - (note ? 8 : 0), 19, ink, 'left', 192);
    if (note) text(note, 152, y + 14, 12, muted, 'left', 192);
    const unscored = row.bot && report.mode === 'holdem';
    text(unscored ? '—' : signed(row.change), 423, y, 25, row.change > 0 ? red : ink, 'right', 70);
  }
  const mixed = report.mode === 'holdem' && report.rows.some(row => row.bot);
  text(report.practice ? '练习局 · 不计入总分' : mixed ? '积分按真人之间的名次计算' : '♣   FIND FRIENDS POKER   ♦',
    240, height - 37, 14, gold);
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(Error('无法生成战报图片')), 'image/png');
  });
}
