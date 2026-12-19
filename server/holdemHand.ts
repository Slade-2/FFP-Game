import { awardPot, buildPots, rankHand, shuffleDeck, type Award, type Contribution } from './holdemRules';
import type { Card } from './rules';

export type HoldemAction = 'fold' | 'check' | 'call' | 'raise' | 'allin';
export type HoldemActionSource = 'human' | 'bot' | 'timeout' | 'system';
type Street = 'preflop' | 'flop' | 'turn' | 'river';

export interface HoldemBlindsInfo {
  smallSeat: number;
  smallPosted: number;
  bigSeat: number;
  bigPosted: number;
  nominalSmall: number;
  nominalBig: number;
}

export interface HoldemActionInfo {
  seat: number;
  action: HoldemAction;
  effectiveAction: HoldemAction;
  payment: number;
  betAfter: number;
  allIn: boolean;
  calledAllIn: boolean;
  source: HoldemActionSource;
}

export interface HoldemStreetInfo {
  street: Street;
  autoRunout: boolean;
  dealtCards: Card[];
}

export interface HoldemHandObserver {
  onDeal?: (hand: HoldemHand) => void;
  onBlinds?: (hand: HoldemHand, info: HoldemBlindsInfo) => void;
  onAction?: (hand: HoldemHand, info: HoldemActionInfo) => void;
  onActorSelected?: (hand: HoldemHand, actor: number | null) => void;
  onStreet?: (hand: HoldemHand, info: HoldemStreetInfo) => void;
  onHandFinished?: (hand: HoldemHand) => void;
}

interface HandPlayer extends Contribution {
  startingChips: number;
  cards: Card[];
  bet: number;
  acted: boolean;
  action: HoldemAction | null;
}

interface HandResult {
  showdown: boolean;
  awards: Award[];
  refund: { seat: number; amount: number } | null;
}

export function nextSeat<T extends { seat: number }>(players: T[], after: number): T {
  return players.find(player => player.seat > after) ?? players[0];
}

const handObservers = new WeakMap<HoldemHand, HoldemHandObserver>();

export class HoldemHand {
  readonly players: HandPlayer[];
  readonly board: Card[] = [];
  readonly smallSeat: number;
  readonly bigSeat: number;
  street: Street = 'preflop';
  actor: number | null = null;
  result: HandResult | null = null;

  private target: number;
  private increment: number;

  constructor(
    stacks: { seat: number; chips: number }[],
    readonly button: number,
    readonly bigBlind: number,
    private readonly deck: Card[] = shuffleDeck(),
    observer?: HoldemHandObserver,
  ) {
    if (observer) handObservers.set(this, observer);
    this.players = stacks.map(({ seat, chips }) => ({
      seat, chips, startingChips: chips, cards: [], committed: 0, bet: 0,
      folded: false, acted: false, action: null,
    })).sort((a, b) => a.seat - b.seat);
    const small = stacks.length === 2 ? this.player(button) : nextSeat(this.players, button);
    const big = nextSeat(this.players, small.seat);
    this.smallSeat = small.seat;
    this.bigSeat = big.seat;
    let dealer = button;
    for (let i = 0; i < this.players.length * 2; i++) {
      const p = nextSeat(this.players, dealer);
      p.cards.push(this.deck.shift()!);
      dealer = p.seat;
    }
    this.observe(obs => obs.onDeal?.(this));
    const smallPosted = Math.min(small.chips, bigBlind / 2);
    const bigPosted = Math.min(big.chips, bigBlind);
    this.pay(small, smallPosted);
    this.pay(big, bigPosted);
    // 大盲不足额时，其他有筹码的玩家仍以完整大盲作为开局跟注额。
    this.target = this.increment = bigBlind;
    this.observe(obs => obs.onBlinds?.(this, {
      smallSeat: small.seat,
      smallPosted,
      bigSeat: big.seat,
      bigPosted,
      nominalSmall: bigBlind / 2,
      nominalBig: bigBlind,
    }));
    this.advance(big.seat);
  }

  get potAmounts(): number[] {
    return this.result ? this.result.awards.map(p => p.amount) : buildPots(this.players).map(p => p.amount);
  }

  options(seat: number) {
    const p = this.players.find(item => item.seat === seat);
    if (this.result || !p || p.folded || !p.chips) return null;
    const call = Math.min(p.chips, this.target - p.bet);
    const maxRaise = p.bet + p.chips;
    const minRaise = this.target + this.increment;
    const open = !p.acted && this.players.some(other => other !== p && !other.folded && other.chips > 0);
    return {
      call, minRaise, maxRaise,
      canRaise: open && maxRaise >= minRaise,
      canAllIn: open || call === p.chips,
    };
  }

  act(seat: number, action: HoldemAction, amount?: number, source: HoldemActionSource = 'human'): void {
    if (this.actor !== seat || this.result) throw new Error('未轮到你行动');
    const p = this.player(seat);
    const options = this.options(seat)!;
    if (action !== 'raise' && amount !== undefined) throw new Error('该操作不能指定金额');
    let payment = 0;
    switch (action) {
      case 'fold':
        p.folded = true;
        break;
      case 'check':
        if (options.call) throw new Error('需要跟注或弃牌');
        break;
      case 'call':
        if (!options.call) throw new Error('无需跟注');
        payment = options.call;
        break;
      case 'raise':
        if (!options.canRaise || amount === undefined || !Number.isSafeInteger(amount)
          || amount < options.minRaise || amount > options.maxRaise) throw new Error('加注金额无效');
        payment = amount - p.bet;
        break;
      case 'allin':
        if (!options.canAllIn) throw new Error('当前不能全下加注');
        payment = p.chips;
        break;
      default:
        throw new Error('下注操作无效');
    }

    this.pay(p, payment);
    if (p.bet > this.target) {
      const increase = p.bet - this.target;
      if (increase >= this.increment) {
        this.increment = increase;
        for (const other of this.players) other.acted = false;
      }
      // 短全下只提高跟注目标，已行动者的加注权保持关闭。
      this.target = p.bet;
    }
    p.acted = true;
    p.action = p.chips ? action : 'allin';
    const allIn = p.chips === 0 && !p.folded;
    const calledAllIn = action === 'call' && allIn;
    this.observe(obs => obs.onAction?.(this, {
      seat,
      action,
      effectiveAction: p.action!,
      payment,
      betAfter: p.bet,
      allIn,
      calledAllIn,
      source,
    }));
    this.advance(p.seat);
  }

  timeout(): void {
    if (this.actor !== null) this.act(this.actor, this.options(this.actor)!.call ? 'fold' : 'check', undefined, 'timeout');
  }

  private observe(fn: (observer: HoldemHandObserver) => void): void {
    const observer = handObservers.get(this);
    if (!observer) return;
    try {
      fn(observer);
    } catch {
      // 观察器异常不得影响实战牌局流程。
    }
  }

  private player(seat: number): HandPlayer {
    return this.players.find(p => p.seat === seat)!;
  }

  private pay(p: HandPlayer, amount: number) {
    p.chips -= amount;
    p.bet += amount;
    p.committed += amount;
  }

  private advance(after: number) {
    const live = this.players.filter(p => !p.folded);
    if (live.length === 1) {
      this.observe(obs => obs.onActorSelected?.(this, null));
      return this.finish(live);
    }

    const active = live.filter(p => p.chips > 0);
    if (active.length <= 1) {
      // 最后一名可行动者只需决定是否跟齐对手实际投入；不能向空边池下注。
      this.target = Math.max(...live.map(p => p.bet));
      if (active.length && active[0].bet < this.target) {
        this.actor = active[0].seat;
        this.observe(obs => obs.onActorSelected?.(this, this.actor));
        return;
      }
      this.observe(obs => obs.onActorSelected?.(this, null));
      while (this.street !== 'river') {
        const dealtCards = this.dealStreet();
        this.observe(obs => obs.onStreet?.(this, { street: this.street, autoRunout: true, dealtCards }));
      }
      return this.finish(live);
    }
    const pending = active.filter(p => !p.acted || p.bet < this.target);
    if (pending.length) {
      this.actor = nextSeat(pending, after).seat;
      this.observe(obs => obs.onActorSelected?.(this, this.actor));
      return;
    }
    if (this.street === 'river') {
      this.observe(obs => obs.onActorSelected?.(this, null));
      return this.finish(live);
    }
    this.observe(obs => obs.onActorSelected?.(this, null));
    const dealtCards = this.dealStreet();
    for (const p of this.players) {
      p.bet = 0;
      p.acted = false;
      p.action = null;
    }
    this.target = 0;
    this.increment = this.bigBlind;
    this.actor = nextSeat(active, this.button).seat;
    this.observe(obs => obs.onStreet?.(this, { street: this.street, autoRunout: false, dealtCards }));
  }

  private dealStreet(): Card[] {
    this.deck.shift(); // 每次发公共牌前烧一张
    this.street = this.street === 'preflop' ? 'flop' : this.street === 'flop' ? 'turn' : 'river';
    const dealt = this.deck.splice(0, this.street === 'flop' ? 3 : 1);
    this.board.push(...dealt);
    return dealt.map(card => ({ ...card }));
  }

  private finish(live: HandPlayer[]) {
    this.actor = null;
    const [top, second] = [...this.players].sort((a, b) => b.committed - a.committed);
    const excess = top.committed - second.committed;
    if (excess > 0) {
      top.committed -= excess;
      top.bet -= excess;
      top.chips += excess;
    }
    const showdown = live.length > 1;
    const ranks = new Map(showdown ? live.map(p => [p.seat, rankHand([...p.cards, ...this.board])]) : []);
    const awards = buildPots(this.players).map(pot => awardPot(pot, ranks, this.button));
    for (const pot of awards) {
      for (const winner of pot.winners) this.player(winner.seat).chips += winner.amount;
    }
    this.result = { showdown, awards, refund: excess ? { seat: top.seat, amount: excess } : null };
    this.observe(obs => obs.onHandFinished?.(this));
  }
}
