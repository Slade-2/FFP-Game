import type { HoldemState } from '../../server/holdem';
import type { TributeState } from '../../server/tribute';
import { playNames } from './cards';
import type { Card, GameOver } from './types';

export type SfxCue =
  | 'throw' | 'water' | 'tomato' | 'egg'
  | 'uiTap'
  | 'cardSelect'
  | 'deal'
  | 'playSingle'
  | 'playPair'
  | 'playFour'
  | 'playTriple'
  | 'playStraight'
  | 'playFlush'
  | 'playFullHouse'
  | 'playFourWithOne'
  | 'playStraightFlush'
  | 'pass'
  | 'myTurn'
  | 'callCard'
  | 'teamReveal'
  | 'tributeExchange'
  | 'boardFlip'
  | 'bet'
  | 'fold'
  | 'allIn'
  | 'eliminate'
  | 'win'
  | 'lose'
  | 'champion'
  | 'emoteTea'
  | 'emoteFortune'
  | 'emoteHurry'
  | 'emoteAdmire'
  | 'emoteCheer'
  | 'emoteChill';

export type PlayStyleKey =
  | 'single'
  | 'pair'
  | 'four'
  | 'triple'
  | 'straight'
  | 'flush'
  | 'full_house'
  | 'four_with_one'
  | 'straight_flush';

export interface PlayEffectSpec {
  style: PlayStyleKey;
  /** Strictly ascending visual grandeur level: 0-2 normal plays, 3-8 big hands (8 = 同花顺). */
  tier: number;
  isBig: boolean;
  label: string;
  subtitle?: string;
  durationMs: number;
  particles: number;
  clouds: boolean;
  rays: boolean;
  shake: boolean;
  sfx: SfxCue;
}

const SPECS: Record<PlayStyleKey, PlayEffectSpec> = {
  single: {
    style: 'single',
    tier: 0,
    isBig: false,
    label: playNames.SINGLE,
    durationMs: 340,
    particles: 0,
    clouds: false,
    rays: false,
    shake: false,
    sfx: 'playSingle',
  },
  pair: {
    style: 'pair',
    tier: 1,
    isBig: false,
    label: playNames.PAIR,
    durationMs: 380,
    particles: 0,
    clouds: false,
    rays: false,
    shake: false,
    sfx: 'playPair',
  },
  four: {
    style: 'four',
    tier: 2,
    isBig: false,
    label: playNames.FOUR,
    durationMs: 460,
    particles: 4,
    clouds: false,
    rays: false,
    shake: false,
    sfx: 'playFour',
  },
  triple: {
    style: 'triple',
    tier: 3,
    isBig: true,
    label: playNames.TRIPLE,
    durationMs: 1750,
    particles: 6,
    clouds: false,
    rays: false,
    shake: false,
    sfx: 'playTriple',
  },
  straight: {
    style: 'straight',
    tier: 4,
    isBig: true,
    label: playNames.STRAIGHT,
    durationMs: 1850,
    particles: 8,
    clouds: false,
    rays: false,
    shake: false,
    sfx: 'playStraight',
  },
  flush: {
    style: 'flush',
    tier: 5,
    isBig: true,
    label: playNames.FLUSH,
    durationMs: 1950,
    particles: 10,
    clouds: false,
    rays: true,
    shake: false,
    sfx: 'playFlush',
  },
  full_house: {
    style: 'full_house',
    tier: 6,
    isBig: true,
    label: playNames.FULL_HOUSE,
    durationMs: 2050,
    particles: 12,
    clouds: true,
    rays: true,
    shake: false,
    sfx: 'playFullHouse',
  },
  four_with_one: {
    style: 'four_with_one',
    tier: 7,
    isBig: true,
    label: playNames.FOUR_WITH_ONE,
    durationMs: 2180,
    particles: 14,
    clouds: true,
    rays: true,
    shake: true,
    sfx: 'playFourWithOne',
  },
  straight_flush: {
    style: 'straight_flush',
    tier: 8,
    isBig: true,
    label: playNames.STRAIGHT_FLUSH,
    durationMs: 2300,
    particles: 18,
    clouds: true,
    rays: true,
    shake: true,
    sfx: 'playStraightFlush',
  },
};

/**
 * Maps both 打花/打朋友/贡牌 PlayType codes and 德州扑克 Chinese hand rank names
 * to a unified, strictly escalating visual & audio specification.
 */
export function getPlayEffect(type: string | null | undefined): PlayEffectSpec {
  switch (type) {
    case 'SINGLE':
      return SPECS.single;
    case '高牌':
      return { ...SPECS.single, label: type };
    case 'PAIR':
      return SPECS.pair;
    case '一对':
    case '两对':
      return { ...SPECS.pair, label: type };
    case 'FOUR':
      return SPECS.four;
    case 'TRIPLE':
      return SPECS.triple;
    case '三条':
      return { ...SPECS.triple, label: '三条' };
    case 'STRAIGHT':
    case '顺子':
      return SPECS.straight;
    case 'FLUSH':
      return SPECS.flush;
    case '同花':
      return { ...SPECS.flush, label: type };
    case 'FULL_HOUSE':
    case '葫芦':
      return SPECS.full_house;
    case 'FOUR_WITH_ONE':
      return SPECS.four_with_one;
    case '四条':
      return { ...SPECS.four_with_one, label: '四条' };
    case 'STRAIGHT_FLUSH':
    case '同花顺':
      return SPECS.straight_flush;
    default:
      return SPECS.single;
  }
}

export type TableBannerKind =
  | 'big-play'
  | 'call'
  | 'team-reveal'
  | 'all-in'
  | 'eliminate'
  | 'champion'
  | 'tribute'
  | 'deal'
  | 'win'
  | 'lose';

export interface TableEffectEvent {
  id: number;
  kind: TableBannerKind;
  tier: number;
  title: string;
  subtitle?: string;
  suit?: number;
  card?: Card;
  particles: number;
  clouds: boolean;
  rays: boolean;
  shake: boolean;
  durationMs: number;
}

let nextEffectId = 1;

export function createBigPlayEffect(
  type: string,
  options: { subtitle?: string; suit?: number } = {},
): TableEffectEvent | null {
  const spec = getPlayEffect(type);
  if (!spec.isBig) return null;
  return {
    id: nextEffectId++,
    kind: 'big-play',
    tier: spec.tier,
    title: spec.label,
    subtitle: options.subtitle,
    suit: options.suit,
    particles: spec.particles,
    clouds: spec.clouds,
    rays: spec.rays,
    shake: spec.shake,
    durationMs: spec.durationMs,
  };
}

export function createBannerEffect(
  kind: Exclude<TableBannerKind, 'big-play'>,
  title: string,
  options: Partial<Pick<TableEffectEvent, 'subtitle' | 'card' | 'tier' | 'particles' | 'clouds' | 'rays' | 'shake' | 'durationMs'>> = {},
): TableEffectEvent {
  const defaults: Record<Exclude<TableBannerKind, 'big-play'>, Omit<TableEffectEvent, 'id' | 'kind' | 'title'>> = {
    call: { tier: 4, particles: 8, clouds: false, rays: true, shake: false, durationMs: 920 },
    'team-reveal': { tier: 5, particles: 10, clouds: true, rays: true, shake: false, durationMs: 880 },
    'all-in': { tier: 7, particles: 14, clouds: true, rays: true, shake: true, durationMs: 880 },
    eliminate: { tier: 4, particles: 6, clouds: false, rays: false, shake: false, durationMs: 920 },
    champion: { tier: 8, particles: 18, clouds: true, rays: true, shake: true, durationMs: 1100 },
    tribute: { tier: 4, particles: 8, clouds: false, rays: true, shake: false, durationMs: 760 },
    deal: { tier: 2, particles: 6, clouds: false, rays: false, shake: false, durationMs: 560 },
    win: { tier: 6, particles: 14, clouds: true, rays: true, shake: false, durationMs: 980 },
    lose: { tier: 3, particles: 0, clouds: false, rays: false, shake: false, durationMs: 760 },
  };
  return {
    id: nextEffectId++,
    kind,
    title,
    ...defaults[kind],
    ...options,
  };
}

export function classifyGameOutcome(result: GameOver, mySeat: number): 'win' | 'lose' | 'neutral' {
  const change = result.scoreChanges?.[mySeat] ?? (result.yourSeat === mySeat ? result.yourScoreChange : undefined);
  if (typeof change === 'number') {
    if (change > 0) return 'win';
    if (change < 0) return 'lose';
    return 'neutral';
  }
  return result.rankings[0] === mySeat ? 'win' : 'lose';
}

export type HoldemDiffEvent =
  | { type: 'deal'; handNumber: number }
  | { type: 'board-flip'; street: HoldemState['street']; newIndices: number[] }
  | { type: 'action'; seat: number; action: 'fold' | 'check' | 'call' | 'raise' | 'allin'; bet: number }
  | { type: 'my-turn' }
  | { type: 'showdown'; hand: string; wonByMe: boolean; winnerSeats: number[] }
  | { type: 'hand-result'; wonByMe: boolean; lostByMe: boolean; winnerSeats: number[] }
  | { type: 'eliminate'; seats: number[]; includesMe: boolean; myRank: number | null }
  | { type: 'champion'; winnerSeat: number; isMe: boolean };

/**
 * Pure state-transition detector for Texas Hold'em snapshots.
 * Suppresses spurious replay animations/sounds when reconnecting mid-hand.
 */
export function diffHoldemState(
  prev: HoldemState | null,
  next: HoldemState,
  mySeat: number,
  enteredFresh: boolean,
): HoldemDiffEvent[] {
  const events: HoldemDiffEvent[] = [];

  if (!prev) {
    if (enteredFresh && !next.result && next.board.length === 0) {
      events.push({ type: 'deal', handNumber: next.handNumber });
      if (next.actor === mySeat) events.push({ type: 'my-turn' });
    }
    return events;
  }

  const newHand = next.handNumber !== prev.handNumber;
  if (newHand) {
    events.push({ type: 'deal', handNumber: next.handNumber });
  } else if (next.board.length > prev.board.length) {
    const newIndices: number[] = [];
    for (let i = prev.board.length; i < next.board.length; i++) newIndices.push(i);
    events.push({ type: 'board-flip', street: next.street, newIndices });
  }

  if (!newHand && !prev.result) {
    for (const cur of next.players) {
      const old = prev.players.find(p => p.seat === cur.seat);
      if (!old) continue;
      // bet 是整轮下注，换街时还会清零。结算快照已加回各池奖金和未跟注额。
      const refund = next.result?.refund;
      const won = next.result?.awards.reduce((sum, a) =>
        sum + (a.winners.find(w => w.seat === cur.seat)?.amount ?? 0), 0) ?? 0;
      const spent = old.chips - cur.chips + won + (refund?.seat === cur.seat ? refund.amount : 0);
      if (spent > 0) {
        const action = cur.allIn || cur.action === 'allin' ? 'allin' : cur.action === 'raise' ? 'raise' : 'call';
        events.push({ type: 'action', seat: cur.seat, action, bet: spent });
      } else if (cur.folded && !old.folded) {
        events.push({ type: 'action', seat: cur.seat, action: 'fold', bet: 0 });
      } else if (prev.actor === cur.seat && (next.street !== prev.street || cur.action === 'check' && prev.turnId !== next.turnId)) {
        events.push({ type: 'action', seat: cur.seat, action: 'check', bet: 0 });
      }
    }
  }

  // Detect newly settled hand
  if (next.result && (!prev.result || newHand)) {
    const winnerSeats = [...new Set(next.result.awards.flatMap(a => a.winners.map(w => w.seat)))];
    const wonByMe = winnerSeats.includes(mySeat);
    const me = next.players.find(p => p.seat === mySeat);
    const lostByMe = Boolean(me && !me.rank && !wonByMe && (!me.folded || me.bet > 0));

    if (next.result.showdown) {
      // Pick the highest-tier winning hand among all pots for celebration
      let topHand: string | null = null;
      let topTier = -1;
      for (const award of next.result.awards) {
        if (!award.hand) continue;
        const spec = getPlayEffect(award.hand);
        if (spec.tier > topTier) {
          topTier = spec.tier;
          topHand = award.hand;
        }
      }
      if (topHand) {
        events.push({ type: 'showdown', hand: topHand, wonByMe, winnerSeats });
      }
    }
    events.push({ type: 'hand-result', wonByMe, lostByMe, winnerSeats });
  }

  // Detect newly eliminated players and tournament champion
  const newlyEliminated = next.players
    .filter(cur => {
      const old = prev.players.find(p => p.seat === cur.seat);
      return cur.rank !== null && cur.rank > 1 && (!old || old.rank === null);
    })
    .map(p => p.seat);
  if (newlyEliminated.length) {
    const myPlayer = next.players.find(p => p.seat === mySeat);
    events.push({
      type: 'eliminate',
      seats: newlyEliminated,
      includesMe: newlyEliminated.includes(mySeat),
      myRank: newlyEliminated.includes(mySeat) ? (myPlayer?.rank ?? null) : null,
    });
  }

  const prevChampion = prev.players.find(p => p.rank === 1);
  const nextChampion = next.players.find(p => p.rank === 1);
  if (nextChampion && !prevChampion) {
    events.push({ type: 'champion', winnerSeat: nextChampion.seat, isMe: nextChampion.seat === mySeat });
  }

  // Detect turn switching to me
  if (
    !next.result
    && next.actor === mySeat
    && (newHand || prev.actor !== mySeat || prev.turnId !== next.turnId)
  ) {
    events.push({ type: 'my-turn' });
  }

  return events;
}

export type TributeDiffEvent =
  | { type: 'give' }
  | { type: 'transfer'; kind: 'take' | 'return' | 'pick' }
  | { type: 'done' }
  | { type: 'my-turn' };

export function diffTributeState(
  prev: TributeState | null,
  next: TributeState,
  mySeat: number,
  freshStart: boolean,
): TributeDiffEvent[] {
  const events: TributeDiffEvent[] = [];

  if (!prev) {
    if (freshStart && next.stage === 'give') {
      events.push({ type: 'give' });
    }
    return events;
  }

  const prevTaken = prev.gifts.filter(g => g.to !== null).length;
  const nextTaken = next.gifts.filter(g => g.to !== null).length;
  const prevPicked = prev.returns.filter(r => r.to !== null).length;
  const nextPicked = next.returns.filter(r => r.to !== null).length;

  if (next.stage === 'give' && prev.stage !== 'give') {
    events.push({ type: 'give' });
  } else if (next.stage === 'done' && prev.stage !== 'done') {
    events.push({ type: 'done' });
  } else if (next.returns.length > prev.returns.length) {
    events.push({ type: 'transfer', kind: 'return' });
  } else if (nextPicked > prevPicked) {
    events.push({ type: 'transfer', kind: 'pick' });
  } else if (nextTaken > prevTaken) {
    events.push({ type: 'transfer', kind: 'take' });
  }

  const wasMyTurn = prev.actors.includes(mySeat) && prev.stage !== 'give' && prev.stage !== 'done';
  const isMyTurn = next.actors.includes(mySeat) && next.stage !== 'give' && next.stage !== 'done';
  if (isMyTurn && (!wasMyTurn || prev.stage !== next.stage || nextTaken !== prevTaken || nextPicked !== prevPicked)) {
    events.push({ type: 'my-turn' });
  }

  return events;
}
