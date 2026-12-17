import { randomInt } from 'node:crypto';
import type { Card } from './rules';

export const SEAT_COUNT = 6;
export const LEVEL_MS = 5 * 60_000;
const smallBlinds = [10, 15, 25, 50, 75, 100, 150, 200, 300, 400, 600, 800, 1000, 1500, 2000];

export function smallBlind(level: number): number {
  if (level <= smallBlinds.length) return smallBlinds[level - 1];
  // 3000、4000、6000、8000……每两级翻倍。
  const extra = level - smallBlinds.length;
  return (extra % 2 ? 3000 : 2000) * 2 ** Math.floor(extra / 2);
}

export function shuffleDeck(): Card[] {
  const deck = Array.from({ length: 52 }, (_, i) => ({ r: Math.floor(i / 4), s: i % 4 }));
  for (let i = deck.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

const hands = ['高牌', '一对', '两对', '三条', '顺子', '同花', '葫芦', '四条', '同花顺'] as const;

export interface HandRank {
  name: typeof hands[number];
  value: number;
}

function rankFive(cards: Card[]): HandRank {
  // 沿用打花牌面编码 4…A、2、3，德州只比点数，2 和 3 最小。
  const ranks = cards.map(({ r }) => r < 11 ? r + 4 : r - 9).sort((a, b) => b - a);
  const flush = cards.every(card => card.s === cards[0].s);
  const counts = new Map<number, number>();
  for (const rank of ranks) counts.set(rank, (counts.get(rank) ?? 0) + 1);
  const groups = [...counts].sort(([a, x], [b, y]) => y - x || b - a);
  const straight = groups.length === 5 && (
    ranks[0] - ranks[4] === 4 ? ranks[0] : ranks[0] === 14 && ranks[1] === 5 ? 5 : 0
  );
  const first = groups[0][1];
  const second = groups[1][1];
  let kind = 0;
  if (straight && flush) kind = 8;
  else if (first === 4) kind = 7;
  else if (first === 3 && second === 2) kind = 6;
  else if (flush) kind = 5;
  else if (straight) kind = 4;
  else if (first === 3) kind = 3;
  else if (second === 2) kind = 2;
  else if (first === 2) kind = 1;

  // 牌型后按张数、点数降序比较每组，末尾的单张即踢脚。顺子只比顶张。
  const key = straight ? [straight] : groups.map(([rank]) => rank);
  let value = kind;
  for (let i = 0; i < 5; i++) value = value * 15 + (key[i] ?? 0);
  return { name: hands[kind], value };
}

// 摊牌时枚举七选五的 21 种组合，允许完全采用公共牌。
export function rankHand(cards: Card[]): HandRank {
  if (cards.length !== 7) throw new Error('摊牌需要七张牌');
  let best: HandRank | undefined;
  for (let i = 0; i < 6; i++) {
    for (let j = i + 1; j < 7; j++) {
      const rank = rankFive(cards.filter((_, k) => k !== i && k !== j));
      if (!best || rank.value > best.value) best = rank;
    }
  }
  return best!;
}

export interface Contribution {
  seat: number;
  chips: number;
  committed: number;
  folded: boolean;
}

export interface Pot {
  amount: number;
  eligible: number[];
}

export interface Award {
  amount: number;
  winners: { seat: number; amount: number }[];
  hand: HandRank['name'] | null;
}

// 只有未弃牌的全下玩家会划出新边池。弃牌的投入照算，但不参与比牌。
export function buildPots(players: Contribution[]): Pot[] {
  const caps = players.filter(p => !p.folded && p.chips === 0).map(p => p.committed);
  caps.push(Math.max(...players.map(p => p.committed)));
  let previous = 0;
  const pots: Pot[] = [];
  for (const cap of [...new Set(caps)].sort((a, b) => a - b)) {
    if (!cap) continue;
    const amount = players.reduce((sum, p) => sum + Math.max(0, Math.min(cap, p.committed) - previous), 0);
    const eligible = players.filter(p => !p.folded && p.committed >= cap).map(p => p.seat);
    pots.push({ amount, eligible });
    previous = cap;
  }
  return pots;
}

export function awardPot(pot: Pot, ranks: Map<number, HandRank>, button: number): Award {
  const best = Math.max(...pot.eligible.map(seat => ranks.get(seat)?.value ?? 0));
  const distance = (seat: number) => (seat - button - 1 + SEAT_COUNT) % SEAT_COUNT;
  const winners = pot.eligible
    .filter(seat => (ranks.get(seat)?.value ?? 0) === best)
    .sort((a, b) => distance(a) - distance(b));
  const share = Math.floor(pot.amount / winners.length);
  return {
    amount: pot.amount,
    hand: ranks.get(winners[0])?.name ?? null,
    winners: winners.map((seat, i) => ({
      seat, amount: share + (i < pot.amount % winners.length ? 1 : 0),
    })),
  };
}

export interface Standing {
  seat: number;
  rank: number;
  scoreChange: number;
}

export function placeScore(first: number, last: number, entrants: number): number {
  return (entrants + 1 - first - last) * 2;
}

// 仅传入本手刚淘汰的玩家。并列者占据连续名次，等差数列的均分等于首尾两项的平均值。
export function placeEliminations(
  eliminated: { seat: number; startingChips: number }[], remaining: number, entrants: number,
): Standing[] {
  const ordered = [...eliminated].sort((a, b) => b.startingChips - a.startingChips);
  const result: Standing[] = [];
  for (let i = 0; i < ordered.length;) {
    const rank = remaining + i + 1;
    let end = i + 1;
    while (ordered[end]?.startingChips === ordered[i].startingChips) end++;
    const last = remaining + end;
    const scoreChange = placeScore(rank, last, entrants);
    while (i < end) result.push({ seat: ordered[i++].seat, rank, scoreChange });
  }
  return result;
}
