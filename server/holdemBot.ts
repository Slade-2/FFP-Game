import type { HoldemState } from './holdem';
import type { HoldemAction } from './holdemHand';
import { rankHand } from './holdemRules';
import type { Card } from './rules';

interface Move {
  action: HoldemAction;
  amount?: number;
}

// 只接收行动者自己的客户端快照。未知牌从标准牌组重新取样，不接触牌局对象或实际发牌顺序。
export function chooseHoldemMove(state: HoldemState, random = Math.random): Move {
  const me = state.players.find(p => p.seat === state.actor)!;
  const options = state.options!;
  const { call, minRaise, maxRaise, canRaise, canAllIn } = options;
  const opponents = state.players.filter(p => !p.folded && !p.rank && p !== me).length;
  const maxBet = me.bet + me.chips;
  const excess = state.players.reduce((total, p) => total + Math.max(0, p.bet - maxBet), 0);
  const pot = Math.max(1, state.pots.reduce((total, amount) => total + amount, 0) - excess);
  const strength = state.board.length
    ? estimateEquity(me.cards, state.board, opponents, random)
    : startingStrength(me.cards, opponents);
  const odds = call / (pot + call);
  const risk = call / me.chips;
  const roll = random();

  // 越接近打光筹码，边缘牌需要越高的胜率。小盲补齐、便宜听牌可以适当放宽。
  const threshold = odds + 0.06 + risk * 0.13 + (state.board.length ? 0 : 0.04);
  if (call && strength < threshold && !(odds < 0.16 && roll < 0.18)) return { action: 'fold' };
  if (call === me.chips) return { action: 'allin' };

  const strong = strength >= 0.76;
  if (canAllIn && strong && (me.chips <= 9 * state.big || risk > 0.35 || (strength > 0.9 && roll < 0.12))) {
    return { action: 'allin' };
  }
  const steal = !call && opponents === 1 && roll < 0.06;
  if (canRaise && (steal || (strong && roll < 0.82) || (strength > 0.54 && roll < 0.3))) {
    const size = Math.round((pot + call) * (strong ? 0.72 : 0.48));
    const target = Math.max(minRaise, me.bet + call + size);
    if (target < maxRaise) return { action: 'raise', amount: target };
    if (strong && canAllIn) return { action: 'allin' };
  }
  return { action: call ? 'call' : 'check' };
}

function startingStrength(cards: Card[], opponents: number) {
  const [high, low] = cards.map(c => c.r < 11 ? c.r + 4 : c.r - 9).sort((a, b) => b - a);
  const suited = cards[0].s === cards[1].s;
  const multiway = (opponents - 1) * 0.035;
  if (high === low) return 0.46 + high * 0.037 - multiway;
  const connected = high - low <= 2 ? 0.08 : 0;
  return (high * 2 + low) / 58 + connected + (suited ? 0.07 : 0) - multiway;
}

function estimateEquity(cards: Card[], board: Card[], opponents: number, random: () => number) {
  const seen = new Set([...cards, ...board].map(c => c.r * 4 + c.s));
  const unseen = Array.from({ length: 52 }, (_, i) => ({ r: Math.floor(i / 4), s: i % 4 }))
    .filter((_, i) => !seen.has(i));
  const samples = 48;
  let wins = 0;
  for (let trial = 0; trial < samples; trial++) {
    let left = unseen.length;
    function draw() {
      const i = Math.floor(random() * left);
      --left;
      [unseen[i], unseen[left]] = [unseen[left], unseen[i]];
      return unseen[left];
    }
    const community = [...board];
    while (community.length < 5) community.push(draw());
    const hand = rankHand([...cards, ...community]).value;
    let tied = 1;
    for (let i = 0; i < opponents; i++) {
      const rival = rankHand([draw(), draw(), ...community]).value;
      if (rival > hand) { tied = 0; break; }
      if (rival === hand) tied++;
    }
    if (tied) wins += 1 / tied;
  }
  return wins / samples;
}
