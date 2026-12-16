import { byCard, type Card } from './rules';

export interface TributePlan {
  winners: number[];
  losers: number[];
  giveCount: number;
  returnCount: number;
}

export interface Transfer {
  from: number;
  to: number | null;
  card: Card;
}

export type TributeAction = 'take' | 'return' | 'pick';

export interface TributeState extends TributePlan {
  stage: 'give' | TributeAction | 'done';
  gifts: Transfer[];
  returns: Transfer[];
  actors: number[];
  pickOrder: number[];
}

// 上局决定人数和张数。谁先选还贡牌，必须等新一局发牌后才能确定。
export function planTribute(order: number[], scores: number[], counts: number[]): TributePlan | null {
  const winners = order.filter(seat => scores[seat] > 0);
  const losers = order.filter(seat => scores[seat] < 0);
  if (!winners.length) return null;
  if (winners.length === 3) {
    const first = order[0];
    const distance = (seat: number) => (seat - first + 4) % 4;
    winners.sort((a, b) => counts[a] - counts[b] || distance(a) - distance(b));
  }
  // 单贡 -2、双贡 -4、独打落败 -12，都是每扣 2 分贡一张。
  const giveCount = -scores[losers[0]] / 2;
  return { winners, losers, giveCount, returnCount: giveCount * losers.length / winners.length };
}

function sameCard(a: Card, b: Card): boolean {
  return a.r === b.r && a.s === b.s;
}

export class TributeExchange {
  private readonly gifts: Transfer[];
  private readonly returns: Transfer[] = [];
  private readonly pickOrder: number[];
  private stage: TributeState['stage'] = 'give';

  constructor(private readonly plan: TributePlan, private readonly hands: Card[][]) {
    const { winners, losers, giveCount } = plan;
    // 发牌和每次收牌后手牌都按点数、花色升序排列。
    this.gifts = losers.flatMap(from => hands[from].splice(-giveCount)
      .map(card => ({ from, card, to: null })))
      .sort((a, b) => byCard(b.card, a.card));
    // 大贡先选，每人每轮一张，不按其余贡牌的大小重新排序。
    this.pickOrder = [...new Set(this.gifts.map(gift => gift.from))];
    if (winners.length !== 3) {
      this.gifts.forEach((gift, index) => this.deliver(gift, winners[index % winners.length]));
    }
  }

  get actors(): number[] {
    const { winners } = this.plan;
    if (this.stage === 'return') {
      return winners.filter(seat => !this.returns.some(item => item.from === seat));
    }
    if (this.stage === 'take' || this.stage === 'pick') {
      const pool = this.stage === 'take' ? this.gifts : this.returns;
      const order = this.stage === 'take' ? winners : this.pickOrder;
      return [order[pool.filter(item => item.to !== null).length % order.length]];
    }
    return [];
  }

  get state(): TributeState {
    return {
      ...this.plan, stage: this.stage, actors: this.actors, pickOrder: this.pickOrder,
      gifts: this.gifts.map(item => ({ ...item })), returns: this.returns.map(item => ({ ...item })),
    };
  }

  open(): void {
    if (this.stage !== 'give') throw new Error('贡牌已发出');
    this.stage = this.plan.winners.length === 3 ? 'take' : 'return';
  }

  act(seat: number, stage: TributeAction, cards: Card[]): void {
    if (stage !== this.stage || !this.actors.includes(seat)) throw new Error('当前无需你操作');
    if (stage === 'return') {
      this.returnCards(seat, cards);
      return;
    }
    if (cards.length !== 1) throw new Error('每次只能选一张牌');
    const pool = stage === 'take' ? this.gifts : this.returns;
    const item = pool.find(entry => entry.to === null && sameCard(entry.card, cards[0]));
    if (!item) throw new Error('这张牌不可选');
    this.deliver(item, seat);
    if (pool.every(entry => entry.to !== null)) {
      this.stage = stage === 'take' ? 'return' : 'done';
    }
  }

  auto(seat: number): void {
    if (this.stage === 'return') {
      const cards = this.hands[seat].filter(c => c.r !== 0 || c.s !== 0);
      this.act(seat, this.stage, cards.slice(0, this.plan.returnCount));
    } else if (this.stage === 'take' || this.stage === 'pick') {
      const pool = this.stage === 'take' ? this.gifts : this.returns;
      const cards = pool.filter(item => item.to === null).map(item => item.card);
      this.act(seat, this.stage, [cards.sort(byCard).at(-1)!]);
    }
  }

  private returnCards(seat: number, cards: Card[]): void {
    const { returnCount, losers } = this.plan;
    if (cards.length !== returnCount) throw new Error(`请选择 ${returnCount} 张还贡牌`);
    const hand = this.hands[seat];
    const selected = hand.filter(card => cards.some(c => sameCard(c, card)));
    if (selected.length !== returnCount) throw new Error('还贡必须选择自己持有的不同牌');
    if (selected.some(c => c.r === 0 && c.s === 0)) throw new Error('不能还贡方块4');

    this.hands[seat] = hand.filter(card => !selected.includes(card));
    for (const card of selected) {
      const item = { from: seat, to: null, card };
      this.returns.push(item);
      if (losers.length === 1) this.deliver(item, losers[0]);
    }
    if (this.returns.length === this.gifts.length) {
      this.stage = losers.length === 1 ? 'done' : 'pick';
    }
  }

  private deliver(item: Transfer, seat: number): void {
    item.to = seat;
    this.hands[seat].push(item.card);
    this.hands[seat].sort(byCard);
  }
}
