import type { Card } from './types';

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

export const playNames: Record<string, string> = {
  SINGLE: '单张', PAIR: '对子', TRIPLE: '三张', FOUR: '四张',
  FULL_HOUSE: '三带二', FOUR_WITH_ONE: '四带一', STRAIGHT: '顺子',
  FLUSH: '同花', STRAIGHT_FLUSH: '同花顺',
};

export function signed(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}
