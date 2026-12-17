import type { HoldemState } from '../../server/holdem';
import type { HoldemDiffEvent } from './experience';

export interface ChipMove {
  kind: 'blind' | 'bet' | 'allin' | 'award' | 'refund';
  seat: number;
  amount: number;
  pot: number;
}

export function chipMoves(event: HoldemDiffEvent, state: HoldemState): ChipMove[] {
  const refund = state.result?.refund;
  if (event.type === 'deal') {
    // 短码下盲可能直接发完公共牌并结算，bet 中已经扣掉未跟注的部分。
    return [state.smallSeat, state.bigSeat].map(seat => {
      const bet = state.players.find(p => p.seat === seat)!.bet;
      return { kind: 'blind', seat, amount: bet + (refund?.seat === seat ? refund.amount : 0), pot: 0 };
    });
  }
  if (event.type === 'action' && event.bet > 0) {
    return [{ kind: event.action === 'allin' ? 'allin' : 'bet', seat: event.seat, amount: event.bet, pot: 0 }];
  }
  if (event.type !== 'hand-result' || !state.result) return [];
  // 保留每个池的分配，不能按座位合并。同一玩家可以独赢一个池、平分另一个池。
  const moves = state.result.awards.flatMap((award, pot) =>
    award.winners.map((winner): ChipMove => ({ kind: 'award', pot, ...winner })));
  if (refund) moves.push({ kind: 'refund', pot: state.result.awards.length - 1, ...refund });
  return moves;
}

export function chipCount(amount: number, big: number) {
  return Math.min(6, 1 + Math.floor(Math.log2(1 + amount / big)));
}

export const POT_INTERVAL = 190;
const CHIP_INTERVAL = 35;
type Point = { x: number; y: number };
type Box = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom' | 'width' | 'height'>;

// 从座位朝向桌心的一侧出发。若座位和池在公共牌的两边，沿牌列外缘绕行。
export function chipPath(seat: Box, pot: Box, board: Box): Point[] {
  const center = board.left + board.width / 2;
  const sx = seat.left + seat.width / 2;
  const sy = seat.top + seat.height / 2;
  const target = { x: pot.left + pot.width / 2, y: pot.top + pot.height / 2 };
  const middle = Math.abs(sx - center) < 2;
  const side = middle ? (target.x < center ? -1 : 1) : Math.sign(sx - center);
  const start = {
    x: middle ? sx : sx - side * seat.width * .46,
    y: sy < board.top ? seat.bottom - 3 : sy > board.bottom ? seat.top + 3 : sy,
  };
  const crosses = (start.y >= board.bottom && target.y < board.top)
    || (start.y <= board.top && target.y > board.bottom);
  if (crosses) {
    const x = side === -1 ? board.left - 12 : board.right + 12;
    const upper = { x, y: board.top - 13 };
    const lower = { x, y: board.bottom + 13 };
    const corners = start.y > target.y ? [lower, upper] : [upper, lower];
    if (middle) corners.unshift({ x: sx, y: corners[0].y });
    return [start, ...corners, target];
  }
  if (start.y > board.top && start.y < board.bottom) {
    const x = side === -1 ? board.left - 12 : board.right + 12;
    return [start, { x, y: target.y }, target];
  }
  const lift = target.y < board.top ? -1 : 1;
  return [start, { x: (start.x + target.x) / 2, y: (start.y + target.y) / 2 + lift * 12 }, target];
}

// 将拐角处理成短弧，再按路程分配关键帧时间，短边和长边保持连贯的速度。
function flightFrames(path: Point[]) {
  const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  const points = path.flatMap((p, i) => {
    if (!i || i === path.length - 1) return [p];
    const near = (other: Point) => {
      const f = Math.min(.45, 24 / distance(p, other));
      return { x: p.x + (other.x - p.x) * f, y: p.y + (other.y - p.y) * f };
    };
    const a = near(path[i - 1]), b = near(path[i + 1]);
    return [a, { x: (a.x + 2 * p.x + b.x) / 4, y: (a.y + 2 * p.y + b.y) / 4 }, b];
  });
  let total = 0;
  const lengths = points.map((p, i) => total += i ? distance(p, points[i - 1]) : 0);
  return points.map((p, i) => ({ ...p, offset: lengths[i] / total }));
}

// 同一批的座位、牌列和底池在插入筹码前统一测量，飞行过程中只更新合成层。
export function flyChips(layer: HTMLElement, moves: ChipMove[], big: number, delay = 0) {
  if (!moves.length || !layer.animate) return 0;
  const arena = layer.parentElement!;
  const origin = layer.getBoundingClientRect();
  const board = arena.querySelector('.board-cards')!.getBoundingClientRect();
  if (!origin.width || !origin.height || !board.width) return 0;
  const seats = new Map(Array.from(arena.querySelectorAll<HTMLElement>('[data-chip-seat]'),
    el => [Number(el.dataset.chipSeat), el.getBoundingClientRect()]));
  const pots = Array.from(arena.querySelectorAll('[data-chip-pot]'), el => el.getBoundingClientRect());
  let arrival = 0;
  for (const move of moves) {
    const seat = seats.get(move.seat);
    const pot = pots[move.pot];
    if (!seat || !pot) continue;
    const path = chipPath(seat, pot, board);
    const outgoing = move.kind === 'award' || move.kind === 'refund';
    const route = flightFrames(outgoing ? path.reverse() : path);
    const allIn = move.kind === 'allin';
    const count = allIn ? 9 : chipCount(move.amount, big);
    const duration = allIn ? 520 : outgoing ? 480 : 390;
    const start = delay + move.pot * POT_INTERVAL;
    for (let i = 0; i < count; i++) {
      const chip = document.createElement('i');
      chip.className = 'flying-chip poker-chip ' + move.kind;
      const spread = [0, -1, 1][i % 3] * (allIn ? 9 : 5);
      const frames = route.map(({ x, y, offset }) => {
        const arc = Math.sin(Math.PI * offset);
        const dx = x - origin.left + spread * arc;
        const dy = y - origin.top + spread * arc;
        return {
          offset, opacity: 1,
          transform: `translate3d(${dx}px, ${dy}px, 0) translate(-50%, -50%) rotate(${offset * 330 + i * 40}deg) scale(${.78 + .25 * arc})`,
        };
      });
      layer.appendChild(chip);
      const run = chip.animate(frames, { duration, delay: start + i * CHIP_INTERVAL, easing: 'ease-in-out' });
      run.onfinish = () => chip.remove();
    }
    arrival = Math.max(arrival, start + duration + CHIP_INTERVAL * (count - 1));
  }
  return arrival;
}
