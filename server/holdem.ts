import { randomInt, randomUUID } from 'node:crypto';
import type { GamePlayer } from './game';
import {
  HoldemHand,
  nextSeat,
  type HoldemAction,
  type HoldemActionInfo,
  type HoldemActionSource,
  type HoldemBlindsInfo,
  type HoldemHandObserver,
  type HoldemStreetInfo,
} from './holdemHand';
import { LEVEL_MS, placeEliminations, placeScore, smallBlind, type Standing } from './holdemRules';

export type TournamentResult = (GamePlayer & Standing & { isBot?: boolean; humanRank?: number })[];
export type HoldemState = ReturnType<HoldemTournament['snapshot']>;

export interface HoldemHandContext {
  handNumber: number;
  level: number;
  places: readonly Standing[];
}

export interface HoldemTournamentObserver {
  onDeal?: (hand: HoldemHand, context: HoldemHandContext) => void;
  onBlinds?: (hand: HoldemHand, context: HoldemHandContext, info: HoldemBlindsInfo) => void;
  onAction?: (hand: HoldemHand, context: HoldemHandContext, info: HoldemActionInfo) => void;
  onActorSelected?: (hand: HoldemHand, context: HoldemHandContext, actor: number | null) => void;
  onStreet?: (hand: HoldemHand, context: HoldemHandContext, info: HoldemStreetInfo) => void;
  onHandResult?: (hand: HoldemHand, context: HoldemHandContext, newlyEliminated: Standing[]) => void;
}

// 保留牌桌实际名次。仅真人占计分位，同时淘汰的真人仍平分所占名次的积分。
export function scoreHumans(result: TournamentResult): TournamentResult {
  const humans = result.filter(p => !p.isBot);
  if (humans.length === result.length) return result;
  return result.map(p => {
    if (p.isBot) return { ...p, scoreChange: 0 };
    const humanRank = 1 + humans.filter(other => other.rank < p.rank).length;
    const last = humans.filter(other => other.rank <= p.rank).length;
    return { ...p, humanRank, scoreChange: placeScore(humanRank, last, humans.length) };
  });
}

export class HoldemTournament {
  hand: HoldemHand;
  deadline = 0;
  turnId = '';
  private level = 1;
  private handNumber = 1;
  private readonly places: Standing[] = [];

  constructor(
    private readonly entrants: GamePlayer[],
    private readonly startedAt: number,
    private readonly observer?: HoldemTournamentObserver,
  ) {
    const stacks = entrants.map(p => ({ seat: p.seat, chips: 1500 }));
    this.hand = new HoldemHand(
      stacks,
      stacks[randomInt(stacks.length)].seat,
      smallBlind(1) * 2,
      undefined,
      this.createHandObserver(),
    );
    this.schedule(startedAt);
  }

  act(
    seat: number,
    turnId: string,
    action: HoldemAction,
    amount: number | undefined,
    now: number,
    source: HoldemActionSource = 'human',
  ) {
    if (turnId !== this.turnId || now >= this.deadline) throw new Error('行动已过期');
    this.hand.act(seat, action, amount, source);
    this.schedule(now);
  }

  // 同一桌始终只等待一个时刻：当前行动截止，或上一手结果展示结束。
  tick(now: number): TournamentResult | null {
    if (now < this.deadline) return null;
    if (!this.hand.result) {
      this.hand.timeout();
    } else if (this.places.length === this.entrants.length) {
      return this.places.map(place => ({
        ...place, nickname: this.entrants.find(p => p.seat === place.seat)!.nickname,
      })).sort((a, b) => a.rank - b.rank);
    } else {
      const remaining = this.hand.players.filter(p => p.chips > 0);
      const button = nextSeat(remaining, this.hand.button).seat;
      this.level = this.levelAt(now);
      this.handNumber++;
      this.hand = new HoldemHand(
        remaining,
        button,
        smallBlind(this.level) * 2,
        undefined,
        this.createHandObserver(),
      );
    }
    this.schedule(now);
    return null;
  }

  private levelAt(now: number) {
    return 1 + Math.floor((now - this.startedAt) / LEVEL_MS);
  }

  private context(): HoldemHandContext {
    return { handNumber: this.handNumber, level: this.level, places: this.places };
  }

  private createHandObserver(): HoldemHandObserver | undefined {
    const observer = this.observer;
    if (!observer) return undefined;
    return {
      onDeal: hand => observer.onDeal?.(hand, this.context()),
      onBlinds: (hand, info) => observer.onBlinds?.(hand, this.context(), info),
      onAction: (hand, info) => observer.onAction?.(hand, this.context(), info),
      onActorSelected: (hand, actor) => observer.onActorSelected?.(hand, this.context(), actor),
      onStreet: (hand, info) => observer.onStreet?.(hand, this.context(), info),
    };
  }

  private schedule(now: number) {
    this.turnId = randomUUID();
    const result = this.hand.result;
    if (!result) {
      this.deadline = now + 30_000;
      return;
    }
    const eliminated = this.hand.players.filter(p => p.chips === 0);
    const remaining = this.hand.players.length - eliminated.length;
    const n = this.entrants.length;
    const newlyEliminated = placeEliminations(eliminated, remaining, n);
    this.places.push(...newlyEliminated);
    if (remaining === 1) {
      const winner = this.hand.players.find(p => p.chips > 0)!;
      this.places.push({ seat: winner.seat, rank: 1, scoreChange: (n - 1) * 2 });
    }
    if (this.observer?.onHandResult) {
      try {
        this.observer.onHandResult(this.hand, this.context(), newlyEliminated);
      } catch {
        // 观察器异常不得影响锦标赛结算。
      }
    }
    this.deadline = now + (result.awards.length > 1 ? 10_000 : 7_000);
  }

  // 白名单构造每个座位的报文，牌堆、其他人的底牌和未公开的牌力都留在服务端。
  snapshot(viewer: number | null, serverNow: number) {
    const { hand, level } = this;
    return {
      handNumber: this.handNumber, street: hand.street, board: hand.board, pots: hand.potAmounts,
      button: hand.button, smallSeat: hand.smallSeat, bigSeat: hand.bigSeat,
      level, small: hand.bigBlind / 2, big: hand.bigBlind,
      nextAt: this.startedAt + level * LEVEL_MS,
      nextSmall: smallBlind(Math.max(level + 1, this.levelAt(serverNow))),
      serverNow, deadline: this.deadline, turnId: viewer === null ? '' : this.turnId,
      actor: hand.actor, options: viewer === null ? null : hand.options(viewer), result: hand.result,
      players: this.entrants.map(({ seat }) => {
        const p = hand.players.find(item => item.seat === seat);
        const rank = this.places.find(item => item.seat === seat)?.rank ?? null;
        const reveal = p && (seat === viewer || (hand.result?.showdown && !p.folded));
        return {
          seat, rank, chips: p?.chips ?? 0, bet: p?.bet ?? 0, action: p?.action ?? null,
          folded: p?.folded ?? false, allIn: Boolean(p && p.committed === p.startingChips),
          cards: reveal ? p.cards : [],
        };
      }),
    };
  }
}
