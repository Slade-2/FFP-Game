export interface Card {
  r: number;
  s: number;
}

export type PlayType =
  | 'SINGLE'
  | 'PAIR'
  | 'TRIPLE'
  | 'FULL_HOUSE'
  | 'FOUR'
  | 'FOUR_WITH_ONE'
  | 'STRAIGHT'
  | 'FLUSH'
  | 'STRAIGHT_FLUSH';

export interface Play {
  type: PlayType;
  cards: Card[];
  key: {
    r: number;
    s?: number;
    maxSuit?: number;
  };
}

const TYPE_RANK: Partial<Record<PlayType, number>> = {
  FLUSH: 0,
  STRAIGHT: 1,
  FULL_HOUSE: 2,
  FOUR_WITH_ONE: 3,
  STRAIGHT_FLUSH: 4,
};

export const LEAD_TYPE_RANK: Record<PlayType, number> = {
  SINGLE: 0,
  PAIR: 1,
  TRIPLE: 2,
  FOUR: 3,
  FLUSH: 0,
  STRAIGHT: 1,
  FULL_HOUSE: 2,
  FOUR_WITH_ONE: 3,
  STRAIGHT_FLUSH: 4,
};

function isCard(card: Card): boolean {
  return card != null && Number.isInteger(card.r)
    && Number.isInteger(card.s)
    && card.r >= 0
    && card.r <= 12
    && card.s >= 0
    && card.s <= 3;
}

export function detect(cards: Card[]): Play | null {
  if (!Array.isArray(cards) || cards.length < 1 || cards.length > 5) return null;
  const first = cards[0];
  if (!isCard(first)) return null;
  if (cards.length === 1) {
    return { type: 'SINGLE', cards: [first], key: { r: first.r, s: first.s } };
  }

  // 一手至多五张，直接检查重复并统计点数，不为每次判断创建 Map、Set 或排序副本。
  let high = first;
  let lowRank = first.r;
  let firstCount = 1;
  let otherRank = -1;
  let twoRanks = true;
  let sameSuit = true;
  let distinctRanks = true;
  for (let i = 1; i < cards.length; i++) {
    const card = cards[i];
    if (!isCard(card)) return null;
    for (let j = 0; j < i; j++) {
      if (cards[j].r !== card.r) continue;
      if (cards[j].s === card.s) return null;
      distinctRanks = false;
    }
    if (card.r === first.r) firstCount++;
    else if (otherRank < 0) otherRank = card.r;
    else if (otherRank !== card.r) twoRanks = false;
    if (card.s !== first.s) sameSuit = false;
    if (byCard(card, high) > 0) high = card;
    lowRank = Math.min(lowRank, card.r);
  }

  if (cards.length < 5) {
    if (firstCount !== cards.length) return null;
    if (cards.length === 2) {
      return { type: 'PAIR', cards: [...cards], key: { r: first.r, maxSuit: high.s } };
    }
    return { type: cards.length === 3 ? 'TRIPLE' : 'FOUR', cards: [...cards], key: { r: first.r } };
  }
  if (twoRanks) {
    const mainRank = firstCount >= 3 ? first.r : otherRank;
    const type = firstCount === 1 || firstCount === 4 ? 'FOUR_WITH_ONE' : 'FULL_HOUSE';
    return { type, cards: [...cards], key: { r: mainRank } };
  }
  const straight = distinctRanks && high.r <= 10 && high.r - lowRank === 4;
  if (!sameSuit && !straight) return null;
  const type = straight ? (sameSuit ? 'STRAIGHT_FLUSH' : 'STRAIGHT') : 'FLUSH';
  return { type, cards: [...cards], key: { r: high.r, s: high.s } };
}

function compareKeys(
  previous: Play,
  next: Play,
  mode: 'single' | 'pair' | 'rank' | 'five',
): boolean {
  if (mode === 'single') {
    return (previous.key.s === next.key.s && next.key.r > previous.key.r)
      || (previous.key.r === next.key.r && (next.key.s as number) > (previous.key.s as number));
  }

  if (mode === 'pair') {
    return next.key.r > previous.key.r
      || (next.key.r === previous.key.r
        && (next.key.maxSuit as number) > (previous.key.maxSuit as number));
  }

  if (mode === 'rank') {
    return next.key.r > previous.key.r;
  }

  return next.key.r > previous.key.r
    || (next.key.r === previous.key.r && (next.key.s ?? -1) > (previous.key.s ?? -1));
}

export function beats(previousCards: Card[], nextCards: Card[]): boolean {
  return beatsPlay(detect(previousCards), detect(nextCards));
}

function beatsPlay(previous: Play | null, next: Play | null): boolean {
  if (!previous || !next) {
    return false;
  }

  if (previous.type === 'SINGLE' && next.type === 'SINGLE') {
    return compareKeys(previous, next, 'single');
  }

  if (previous.type === 'PAIR' && next.type === 'PAIR') {
    return compareKeys(previous, next, 'pair');
  }

  if (
    previous.type === next.type
    && (previous.type === 'TRIPLE' || previous.type === 'FOUR')
  ) {
    return compareKeys(previous, next, 'rank');
  }

  const previousRank = TYPE_RANK[previous.type];
  const nextRank = TYPE_RANK[next.type];
  if (previousRank === undefined || nextRank === undefined) {
    return false;
  }

  if (previousRank !== nextRank) {
    return nextRank > previousRank;
  }

  if (previous.type === 'FULL_HOUSE' || previous.type === 'FOUR_WITH_ONE') {
    return compareKeys(previous, next, 'rank');
  }

  return compareKeys(previous, next, 'five');
}

export function findSmallestWinningPlay(
  hand: Card[],
  tableCards: Card[] | null,
  mustIncludeDiamondFour = false,
): Card[] | null {
  if (!tableCards) {
    const sortedHand = [...hand].sort(byCard);
    if (mustIncludeDiamondFour) {
      const diamondFour = sortedHand.find((card) => card.r === 0 && card.s === 0);
      return diamondFour ? [{ ...diamondFour }] : null;
    }
    return sortedHand[0] ? [{ ...sortedHand[0] }] : null;
  }

  const candidates = findAllWinningPlays(hand, tableCards);
  candidates.sort(comparePlayStrength);
  return candidates[0] ?? null;
}

export function byCard(a: Card, b: Card): number {
  return a.r - b.r || a.s - b.s;
}

function byCards(left: Card[], right: Card[]): number {
  for (let i = 0; i < left.length; i++) {
    const diff = byCard(left[i], right[i]);
    if (diff) return diff;
  }
  return 0;
}

// 只在同点数或同花色的组内取组合。visit 只在本次调用期间借用 picked。
function choose(group: Card[], count: number, visit: (picked: Card[]) => void): void {
  if (group.length < count) return;
  if (group.length === count) {
    visit(group);
    return;
  }
  const picked: Card[] = [];
  function collect(start: number): void {
    if (picked.length === count) {
      visit(picked);
      return;
    }
    const end = group.length - count + picked.length;
    for (let i = start; i <= end; i++) {
      picked.push(group[i]);
      collect(i + 1);
      picked.pop();
    }
  }
  collect(0);
}

export function findAllWinningPlays(hand: Card[], tableCards: Card[]): Card[][] {
  const previous = detect(tableCards);
  if (!previous || hand.length < tableCards.length) return [];

  const sorted = [...hand].sort(byCard);
  const winners: Card[][] = [];
  const consider = (cards: Card[]): void => {
    const next = detect(cards);
    if (next && beatsPlay(previous, next)) {
      winners.push(cards.map(card => ({ ...card })));
    }
  };
  const size = tableCards.length;
  if (size === 1) {
    for (const card of sorted) consider([card]);
    return winners;
  }

  const ranks: Card[][] = Array.from({ length: 13 }, () => []);
  for (const card of sorted) {
    if (isCard(card)) ranks[card.r].push(card);
  }
  if (size < 5) {
    for (const group of ranks) choose(group, size, consider);
    return winners;
  }

  // 五张牌型可以跨级。按结构生成，再复用同一套牌型识别和比较规则。
  for (const group of ranks) {
    if (group.length < 3) continue;
    for (const other of ranks) {
      if (other === group || !other.length) continue;
      if (other.length >= 2) {
        choose(group, 3, triple => choose(other, 2, pair => {
          consider([...triple, ...pair].sort(byCard));
        }));
      }
      if (group.length === 4) {
        for (const kicker of other) consider([...group, kicker].sort(byCard));
      }
    }
  }
  const run: Card[] = [];
  function extendRun(rank: number): void {
    if (run.length === 5) {
      consider(run);
      return;
    }
    for (const card of ranks[rank]) {
      run.push(card);
      extendRun(rank + 1);
      run.pop();
    }
  }
  for (let start = 0; start <= 6; start++) extendRun(start);
  for (let suit = 0; suit < 4; suit++) {
    choose(sorted.filter(card => card.s === suit), 5, flush => {
      // 同花顺已在顺子中生成。2、3 仍可组成普通同花。
      if (flush[4].r > 10 || flush[4].r - flush[0].r !== 4) consider(flush);
    });
  }
  // 等强候选保持原先按手牌升序枚举的顺序，机器人据此打破平局。
  return winners.sort(byCards);
}

export function comparePlayStrength(leftCards: Card[], rightCards: Card[]): number {
  const left = detect(leftCards);
  const right = detect(rightCards);
  if (!left || !right) {
    return 0;
  }
  return LEAD_TYPE_RANK[left.type] - LEAD_TYPE_RANK[right.type]
    || left.cards.length - right.cards.length
    || left.key.r - right.key.r
    || (left.key.s ?? left.key.maxSuit ?? -1) - (right.key.s ?? right.key.maxSuit ?? -1);
}
