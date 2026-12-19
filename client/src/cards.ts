import type { Card, GameMode } from './types';

export const modeNames: Record<GameMode, string> = {
  dahua: '打花', dapengyou: '积分-打朋友', tribute: '贡牌-打朋友', holdem: '德州扑克',
};

export const RANK_LABELS = ['4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2', '3'];
export const SUIT_LABELS = ['♦', '♣', '♥', '♠'];
export const SUIT_NAMES = ['方块', '梅花', '红桃', '黑桃'];
export function isRed(card: Card): boolean {
  return card.s === 0 || card.s === 2;
}

export function cardName(card: Card): string {
  return `${SUIT_NAMES[card.s]}${RANK_LABELS[card.r]}`;
}

export function sortCards(cards: Card[]): Card[] {
  return [...cards].sort((a, b) => b.r - a.r || b.s - a.s);
}

export function cardKey(card: Card): number {
  return card.r * 4 + card.s;
}

export function cardFromKey(key: number): Card {
  return { r: Math.floor(key / 4), s: key % 4 };
}

export function cardsFromKeys(keys: readonly number[]): Card[] {
  return keys.map(cardFromKey);
}

// 每次从按下前的选择重算，回滑时才能恢复原来选中的牌。
export function selectRange(hand: Card[], initial: Card[], from: number, to: number): Card[] {
  const range = hand.slice(Math.min(from, to), Math.max(from, to) + 1);
  if (initial.includes(hand[from])) return initial.filter(card => !range.includes(card));
  if (to < from) range.reverse();
  return [...new Set([...initial, ...range])].slice(0, 5);
}

export const playNames: Record<string, string> = {
  SINGLE: '单张', PAIR: '对子', TRIPLE: '三张', FOUR: '四张',
  FULL_HOUSE: '葫芦', FOUR_WITH_ONE: '炸弹', STRAIGHT: '顺子',
  FLUSH: '清一色', STRAIGHT_FLUSH: '同花顺',
};

export function signed(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}
