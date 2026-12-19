<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import {
  ArrowLeft, ArrowLeftRight, Bot, ChevronLeft, ChevronRight, ListTree, Pause, Play, RefreshCw, X, ZoomIn, ZoomOut,
} from '@lucide/vue';
import type { HoldemState } from '../../../server/holdem';
import type { TributeState } from '../../../server/tribute';
import { cardFromKey, cardKey, cardName, cardsFromKeys, modeNames, playNames, RANK_LABELS, sortCards, SUIT_LABELS } from '../cards';
import { useReplay } from '../useReplay';
import type {
  Card,
  FourPlayerReplayFrame,
  GameOver,
  GameState,
  HoldemReplayFrame,
  HoldemStreet,
  ReplayDetailPayload,
  ReplayNode,
  ReplaySource,
  RoomState,
  TablePlay,
  Team,
} from '../types';
import CalledCard from './CalledCard.vue';
import CardView from './CardView.vue';
import GameTable from './GameTable.vue';
import HoldemResults from './HoldemResults.vue';
import HoldemTable from './HoldemTable.vue';
import Results from './Results.vue';
import TransferList from './TransferList.vue';
import TributeTable from './TributeTable.vue';

const props = defineProps<{
  replayId: string;
  token: string;
}>();
const emit = defineEmits<{
  close: [];
  unauthorized: [];
  notFound: [replayId: string];
}>();

const dialog = ref<HTMLDialogElement>();
const nodesOpen = ref(false);
const reviewOpen = ref(false);
const handsZoomed = ref(false);
const selectedHandNumber = ref<number | null>(null);
const scrubSeq = ref<number | null>(null);

const {
  detail,
  currentSeq,
  currentFrame,
  totalFrames,
  playing,
  loading,
  chunkLoading,
  error,
  canPrev,
  canNext,
  canRetry,
  open,
  close,
  seek,
  prev,
  next,
  togglePlay,
  jumpToNode,
  retry,
} = useReplay({
  getToken: () => props.token,
  onUnauthorized: () => emit('unauthorized'),
  onNotFound: id => emit('notFound', id),
});

const dateFmt = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});
const streetNames: Record<HoldemStreet, string> = {
  preflop: '翻牌前',
  flop: '翻牌',
  turn: '转牌',
  river: '河牌',
};

const displaySeq = computed(() => scrubSeq.value ?? currentSeq.value);

function formatCardShort(cardNum: number): string {
  const card = cardFromKey(cardNum);
  return `${SUIT_LABELS[card.s]}${RANK_LABELS[card.r]}`;
}

function formatCardsShort(cardNums: readonly number[] | undefined): string {
  if (!cardNums || !cardNums.length) return '';
  return cardNums.map(formatCardShort).join(' ');
}

function sourceTag(source: ReplaySource): string {
  if (source === 'bot') return '（机器人）';
  if (source === 'timeout') return '（超时托管）';
  return '';
}

const resolvedNames = computed(() => {
  const map = new Map<number, string>();
  const d = detail.value;
  if (!d) return map;
  for (const s of d.meta.seats) map.set(s.seat, s.nickname);
  const f = currentFrame.value;
  if (!f) return map;
  if (f.kind === 'four-player') {
    if (f.names) {
      for (const [seatStr, name] of Object.entries(f.names)) {
        map.set(Number(seatStr), name);
      }
    }
    if (f.result?.totals) {
      for (const t of f.result.totals) map.set(t.seat, t.nickname);
    }
  } else if (f.tournamentResult) {
    for (const row of f.tournamentResult) map.set(row.seat, row.nickname);
  }
  return map;
});

function seatLabel(seat: number | null | undefined, withSelf = true): string {
  if (seat === null || seat === undefined) return '';
  const base = resolvedNames.value.get(seat) ?? `座位 ${seat + 1}`;
  if (withSelf && detail.value && seat === detail.value.mySeat) return `${base}（我）`;
  return base;
}

const caption = computed<{ primary: string; next: string | null }>(() => {
  const f = currentFrame.value;
  const d = detail.value;
  if (!f || !d) return { primary: '', next: null };

  if (f.kind === 'four-player') {
    return formatFourPlayerCaption(f, d);
  }
  return formatHoldemCaption(f);
});

function formatFourPlayerCaption(f: FourPlayerReplayFrame, d: ReplayDetailPayload): { primary: string; next: string | null } {
  const actor = seatLabel(f.actorSeat);
  const src = sourceTag(f.source);
  const p = f.params;
  const nextNames = f.nextActors.map(s => seatLabel(s)).join('、');

  switch (f.action) {
    case 'deal':
      return {
        primary: f.phase === 'tribute' ? '发牌完成（四家各 13 张），准备进入贡牌' : '发牌完成，四家各 13 张',
        next: nextNames
          ? (f.phase === 'calling' ? `等待 ${nextNames} 叫牌` : `轮到 ${nextNames} 首出（须带 ♦4）`)
          : null,
      };
    case 'tribute-give':
      return {
        primary: '贡牌方交出最大手牌',
        next: nextNames
          ? (f.tribute?.stage === 'take' ? `轮到 ${nextNames} 选贡牌` : `等待 ${nextNames} 还贡`)
          : null,
      };
    case 'tribute-open':
      return {
        primary: f.tribute?.stage === 'take' ? '贡牌已公开，等待按顺序选贡' : '贡牌已按大小分配给收贡方',
        next: nextNames
          ? (f.tribute?.stage === 'take' ? `轮到 ${nextNames} 选贡牌` : `等待 ${nextNames} 还贡`)
          : null,
      };
    case 'tribute-take':
      return {
        primary: `${actor}${src} 选走贡牌 ${formatCardsShort(p?.cards)}`,
        next: nextNames
          ? (f.tribute?.stage === 'take' ? `轮到 ${nextNames} 选贡牌` : `等待 ${nextNames} 还贡`)
          : null,
      };
    case 'tribute-return': {
      const done = f.tribute?.stage === 'done';
      return {
        primary: `${actor}${src} 还贡 ${formatCardsShort(p?.cards)}${done ? ' · 换牌完成' : ''}`,
        next: done || !nextNames
          ? null
          : (f.tribute?.stage === 'pick' ? `轮到 ${nextNames} 选还贡牌` : `等待 ${nextNames} 还贡`),
      };
    }
    case 'tribute-pick': {
      const done = f.tribute?.stage === 'done';
      return {
        primary: `${actor}${src} 选走还贡牌 ${formatCardsShort(p?.cards)}${done ? ' · 换牌完成' : ''}`,
        next: done || !nextNames ? null : `轮到 ${nextNames} 选还贡牌`,
      };
    }
    case 'call-request':
      return {
        primary: '进入叫牌阶段',
        next: nextNames ? `等待 ${nextNames} 叫牌` : null,
      };
    case 'call': {
      const cardText = p?.card !== undefined ? cardName(cardFromKey(p.card)) : '';
      const selfNote = p?.selfCall ? '（暗独打）' : '';
      return {
        primary: `${actor}${src} 叫了 ${cardText}${selfNote}`,
        next: nextNames ? `轮到 ${nextNames} 首出（须带 ♦4）` : null,
      };
    }
    case 'play': {
      const typeLabel = p?.playType ? playNames[p.playType] ?? p.playType : '';
      const extras: string[] = [];
      if (p?.callRevealed) extras.push(f.call?.selfCall ? '独打亮牌' : '叫牌亮出');
      if (p?.rank) extras.push(`第 ${p.rank} 名出完`);
      if (p?.isFinalPlay) extras.push('最后一手收官');
      const suffix = extras.length ? ` · ${extras.join(' · ')}` : '';
      return {
        primary: `${actor}${src} 出牌：${typeLabel} ${formatCardsShort(p?.cards)}${suffix}`,
        next: p?.isFinalPlay || !nextNames
          ? null
          : `轮到 ${nextNames}${f.isLead ? ' 领出' : ' 行动'}`,
      };
    }
    case 'pass': {
      const resetNote = p?.roundReset && p.nextLeadSeat !== undefined
        ? ` · 无人接牌，${seatLabel(p.nextLeadSeat)} 重新领出`
        : '';
      return {
        primary: `${actor}${src} 不出${resetNote}`,
        next: nextNames ? `轮到 ${nextNames}${f.isLead ? ' 领出' : ' 行动'}` : null,
      };
    }
    case 'over':
      return {
        primary: `${modeNames[d.meta.mode]}本局结算完成`,
        next: null,
      };
  }
}

function formatHoldemCaption(f: HoldemReplayFrame): { primary: string; next: string | null } {
  const actor = seatLabel(f.actorSeat);
  const src = sourceTag(f.source);
  const p = f.params;
  const nextActor = f.nextActors.length ? seatLabel(f.nextActors[0]) : '';

  switch (f.action) {
    case 'deal':
      return {
        primary: `第 ${f.handNumber} 手发牌 · 盲注 ${f.small}/${f.big}（第 ${f.level} 级）`,
        next: null,
      };
    case 'blinds': {
      const sb = p?.smallSeat !== undefined ? `${seatLabel(p.smallSeat)} 下小盲 ${p.smallPosted ?? f.small}` : '';
      const bb = p?.bigSeat !== undefined ? `${seatLabel(p.bigSeat)} 下大盲 ${p.bigPosted ?? f.big}` : '';
      const joined = [sb, bb].filter(Boolean).join('，');
      return {
        primary: joined || `盲注 ${f.small}/${f.big}`,
        next: nextActor ? `轮到 ${nextActor} 行动` : null,
      };
    }
    case 'fold':
      return {
        primary: `${actor}${src} 弃牌`,
        next: nextActor ? `轮到 ${nextActor} 行动` : null,
      };
    case 'check':
      return {
        primary: `${actor}${src} 过牌`,
        next: nextActor ? `轮到 ${nextActor} 行动` : null,
      };
    case 'call':
    case 'raise':
    case 'allin': {
      const payment = p?.payment ?? 0;
      const betAfter = p?.betAfter ?? 0;
      const requested = p?.requestedAction ?? f.action;
      let verb = '全下';
      if (requested === 'call') verb = '跟注';
      else if (requested === 'raise') verb = '加注';
      const allInSuffix = p?.allIn && verb !== '全下' ? '，已全下' : '';
      return {
        primary: `${actor}${src} ${verb} ${payment}，累计 ${betAfter}${allInSuffix}`,
        next: nextActor ? `轮到 ${nextActor} 行动` : null,
      };
    }
    case 'street': {
      const cards = formatCardsShort(p?.dealtCards);
      const prefix = p?.autoRunout ? '自动发' : '发';
      return {
        primary: `${prefix}${streetNames[f.street]}：${cards}`,
        next: p?.autoRunout || !nextActor ? null : `轮到 ${nextActor} 行动`,
      };
    }
    case 'hand-result': {
      const kind = f.handResult?.showdown ? '摊牌结算' : '其余弃牌收池';
      const elim = p?.eliminated?.length
        ? ' · 淘汰：' + p.eliminated.map(e => `${seatLabel(e.seat)} 第 ${e.rank} 名`).join('、')
        : '';
      return {
        primary: `第 ${f.handNumber} 手${kind}${elim}`,
        next: null,
      };
    }
    case 'tournament-over':
      return {
        primary: '德州锦标赛结算完成',
        next: null,
      };
  }
}

const fourPlayerView = computed(() => {
  const d = detail.value;
  const f = currentFrame.value;
  if (!d || !f || f.kind !== 'four-player') return null;

  const mySeat = d.mySeat;
  const players = d.meta.seats.map(s => {
    const scoreFromResult = f.result?.totals?.find(t => t.seat === s.seat)?.score;
    return {
      seat: s.seat,
      nickname: resolvedNames.value.get(s.seat) ?? s.nickname,
      ready: true,
      connected: true,
      score: scoreFromResult ?? s.score ?? 0,
      isBot: s.isBot,
    };
  });

  const room: RoomState = {
    roomId: d.meta.roomId,
    mode: d.meta.mode,
    kind: d.meta.roomKind,
    testing: d.meta.roomKind === 'test',
    hostSeat: 0,
    phase: f.phase,
    players,
  };

  const tribute: TributeState | null = f.tribute
    ? {
        winners: [...f.tribute.winners],
        losers: [...f.tribute.losers],
        giveCount: f.tribute.giveCount,
        returnCount: f.tribute.returnCount,
        stage: f.tribute.stage,
        gifts: f.tribute.gifts.map(g => ({ from: g.from, to: g.to, card: cardFromKey(g.card) })),
        returns: f.tribute.returns.map(r => ({ from: r.from, to: r.to, card: cardFromKey(r.card) })),
        actors: [...f.tribute.actors],
        pickOrder: [...f.tribute.pickOrder],
      }
    : null;

  const call: GameState['call'] = f.call
    ? { ...cardFromKey(f.call.card), callerSeat: f.call.callerSeat }
    : null;

  const team: Team | null = f.call?.revealed
    ? { callerSeat: f.call.callerSeat, teammateSeat: f.call.holderSeat, selfCall: f.call.selfCall }
    : null;

  const tablePlay: TablePlay | null = f.table
    ? { seat: f.table.seat, cards: cardsFromKeys(f.table.cards), type: f.table.type }
    : null;

  const tableActions = f.tableActions.map(action => (
    action
      ? { seat: action.seat, kind: action.kind, cards: cardsFromKeys(action.cards), type: action.type }
      : null
  ));

  const finalPlay: TablePlay | null = f.finalPlay
    ? { seat: f.finalPlay.seat, cards: cardsFromKeys(f.finalPlay.cards), type: f.finalPlay.type }
    : null;

  const result: GameOver | null = f.result
    ? {
        finishedAt: f.result.finishedAt,
        lastPlay: {
          seat: f.result.lastPlay.seat,
          cards: cardsFromKeys(f.result.lastPlay.cards),
          type: f.result.lastPlay.type,
        },
        nextTribute: f.result.nextTribute,
        remainingHands: f.result.remainingHands.map(cardsFromKeys),
        rankedCount: f.result.rankedCount,
        rankings: [...f.result.rankings],
        scoreChanges: [...f.result.scoreChanges],
        totals: f.result.totals.map(t => ({ ...t })),
      }
    : null;

  const game: GameState = {
    hand: sortCards(cardsFromKeys(f.hands[mySeat] ?? [])),
    tribute,
    turn: {
      seat: f.nextActors[0] ?? -1,
      table: tablePlay,
      tableActions,
      cardCounts: [...f.cardCounts],
      isLead: f.isLead,
      mustIncludeDiamondFour: f.mustIncludeDiamondFour,
      rankings: [...f.rankings],
    },
    canRespond: null,
    calling: false,
    call,
    team,
    deadline: null,
    rankings: [...f.rankings],
    result,
    rematch: null,
  };

  // 四家明牌：自己在首行，其余按逆时针座次排布。贡牌中已贡出的灰牌仅作提示，不计入持牌数。
  const seatOrder = [0, 1, 2, 3].map(offset => (mySeat + offset) % 4);
  const openHands = seatOrder.map(s => {
    const rawHand = f.hands[s] ?? [];
    const realCards = sortCards(cardsFromKeys(rawHand));
    const handSet = new Set(rawHand);
    const givenHints: Card[] = f.phase === 'tribute' && f.tribute && f.tribute.stage !== 'done'
      ? sortCards(
          f.tribute.gifts
            .filter(g => g.from === s && !handSet.has(g.card))
            .map(g => cardFromKey(g.card)),
        )
      : [];
    const receivedKeys = new Set<number>(
      f.phase === 'tribute' && f.tribute
        ? [...f.tribute.gifts, ...f.tribute.returns].filter(x => x.to === s && handSet.has(x.card)).map(x => x.card)
        : [],
    );
    const seatInfo = players.find(p => p.seat === s)!;
    const rank = f.rankings.indexOf(s) + 1;
    let teamBadge = '';
    if (team) {
      const callerSide = (i: number) => i === team.callerSeat || i === team.teammateSeat;
      teamBadge = callerSide(s) === callerSide(mySeat) ? '友' : '敌';
    }
    const items: Array<{ card: Card; given: boolean; received: boolean }> = [
      ...realCards.map(card => ({ card, given: false, received: receivedKeys.has(cardKey(card)) })),
      ...givenHints.map(card => ({ card, given: true, received: false })),
    ].sort((a, b) => b.card.r - a.card.r || b.card.s - a.card.s);

    return {
      seat: s,
      name: seatInfo.nickname,
      isBot: Boolean(seatInfo.isBot),
      isSelf: s === mySeat,
      count: realCards.length,
      rank,
      teamBadge,
      active: f.nextActors.includes(s) || f.actorSeat === s,
      items,
    };
  });

  return {
    mySeat,
    room,
    game,
    tribute,
    call,
    finalPlay,
    result,
    openHands,
    showTribute: f.phase === 'tribute' && tribute !== null,
    showOver: f.phase === 'over' && result !== null,
    hasReview: tribute?.stage === 'done',
  };
});

const holdemView = computed(() => {
  const d = detail.value;
  const f = currentFrame.value;
  if (!d || !f || f.kind !== 'holdem') return null;

  const players = d.meta.seats.map(s => ({
    seat: s.seat,
    nickname: resolvedNames.value.get(s.seat) ?? s.nickname,
    ready: true,
    connected: true,
    score: s.score ?? 0,
    isBot: s.isBot,
  }));

  const room: RoomState = {
    roomId: d.meta.roomId,
    mode: 'holdem',
    kind: d.meta.roomKind,
    testing: d.meta.roomKind === 'test',
    hostSeat: d.meta.seats[0]?.seat ?? 0,
    phase: f.phase === 'over' ? 'over' : 'playing',
    players,
  };

  const state: HoldemState = {
    handNumber: f.handNumber,
    level: f.level,
    small: f.small,
    big: f.big,
    nextSmall: f.small,
    nextAt: 0,
    button: f.button,
    smallSeat: f.smallSeat,
    bigSeat: f.bigSeat,
    street: f.street,
    board: cardsFromKeys(f.board),
    pots: [...f.pots],
    actor: f.actor,
    deadline: 0,
    serverNow: 0,
    turnId: '',
    options: null,
    players: f.players.map(p => ({
      seat: p.seat,
      chips: p.chips,
      bet: p.bet,
      action: p.action,
      folded: p.folded,
      allIn: p.allIn,
      rank: p.rank,
      cards: cardsFromKeys(p.cards),
    })),
    result: f.handResult
      ? {
          showdown: f.handResult.showdown,
          awards: f.handResult.awards.map(a => ({
            amount: a.amount,
            winners: a.winners.map(w => ({ ...w })),
            hand: a.hand as NonNullable<HoldemState['result']>['awards'][number]['hand'],
          })),
          refund: f.handResult.refund ? { ...f.handResult.refund } : null,
        }
      : null,
  };

  return {
    mySeat: d.mySeat,
    room,
    state,
    frame: f,
    showOver: f.phase === 'over' && Boolean(f.tournamentResult),
    tournamentResult: f.tournamentResult ?? null,
  };
});

// 德州关键节点先选手号，再选分街、全下、分池或淘汰。
const holdemHands = computed(() => {
  const d = detail.value;
  if (!d || d.meta.mode !== 'holdem') return [];
  const byHand = new Map<number, ReplayNode[]>();
  for (const node of d.nodes) {
    if (node.handNumber !== undefined) {
      let list = byHand.get(node.handNumber);
      if (!list) {
        list = [];
        byHand.set(node.handNumber, list);
      }
      list.push(node);
    }
  }
  return [...byHand.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([handNumber, nodes]) => ({ handNumber, nodes }));
});

const holdemOverNode = computed(() => {
  const d = detail.value;
  if (!d || d.meta.mode !== 'holdem') return null;
  return d.nodes.find(n => n.kind === 'tournament-over') ?? null;
});

const activeHoldemHandNodes = computed(() => {
  const list = holdemHands.value;
  if (!list.length) return [];
  const chosen = selectedHandNumber.value ?? (currentFrame.value?.kind === 'holdem' ? currentFrame.value.handNumber : list[0].handNumber);
  return list.find(item => item.handNumber === chosen)?.nodes ?? list[0].nodes;
});

const activeHoldemHandNumber = computed(() => {
  const list = holdemHands.value;
  if (!list.length) return null;
  return selectedHandNumber.value ?? (currentFrame.value?.kind === 'holdem' ? currentFrame.value.handNumber : list[0].handNumber);
});

function toggleNodes() {
  nodesOpen.value = !nodesOpen.value;
  if (nodesOpen.value && currentFrame.value?.kind === 'holdem') {
    selectedHandNumber.value = currentFrame.value.handNumber;
  }
}

function selectNode(node: ReplayNode) {
  nodesOpen.value = false;
  void jumpToNode(node.seq);
}

function onScrubInput(event: Event) {
  const target = event.target as HTMLInputElement;
  scrubSeq.value = Number(target.value);
}

function onScrubCommit(event: Event) {
  const target = event.target as HTMLInputElement;
  const targetSeq = Number(target.value);
  scrubSeq.value = null;
  void seek(targetSeq);
}

function handleClose() {
  if (reviewOpen.value) {
    reviewOpen.value = false;
    return;
  }
  if (nodesOpen.value) {
    nodesOpen.value = false;
    return;
  }
  close();
  emit('close');
}

function onKeyDown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null;
  if (target?.tagName === 'INPUT') return;
  if (event.key === 'ArrowLeft') {
    event.preventDefault();
    void prev();
  } else if (event.key === 'ArrowRight') {
    event.preventDefault();
    void next();
  } else if (event.key === ' ') {
    event.preventDefault();
    togglePlay();
  }
}

watch(() => props.replayId, id => {
  nodesOpen.value = false;
  reviewOpen.value = false;
  scrubSeq.value = null;
  selectedHandNumber.value = null;
  if (id) void open(id);
});

watch(currentSeq, () => {
  scrubSeq.value = null;
});

onMounted(() => {
  dialog.value?.showModal();
  void open(props.replayId);
  window.addEventListener('keydown', onKeyDown);
});

onUnmounted(() => {
  window.removeEventListener('keydown', onKeyDown);
  close();
});
</script>

<template>
  <dialog
    ref="dialog"
    class="replay-dialog"
    aria-label="赛后牌局回放"
    @cancel.prevent="handleClose"
    @click.stop
  >
    <div class="replay-shell">
      <header class="replay-header">
        <button type="button" class="back-btn" aria-label="退出回放" @click="close(); emit('close')">
          <ArrowLeft :size="19" /><span>返回</span>
        </button>
        <div class="header-info">
          <span class="replay-pill">赛后回放</span>
          <strong v-if="detail" class="mode-title">{{ modeNames[detail.meta.mode] }}</strong>
          <em v-if="detail?.meta.roomKind === 'test'" class="meta-badge test">测试</em>
          <em v-if="detail && !detail.meta.scored" class="meta-badge unscored">不计分</em>
          <span v-if="detail" class="meta-time">{{ dateFmt.format(new Date(detail.meta.finishedAt)) }}</span>
          <span v-if="holdemView && !holdemView.showOver" class="holdem-meta">
            第 {{ holdemView.frame.handNumber }} 手 · {{ streetNames[holdemView.frame.street] }} ·
            盲注 {{ holdemView.frame.small }}/{{ holdemView.frame.big }}（第 {{ holdemView.frame.level }} 级）
          </span>
          <CalledCard
            v-if="fourPlayerView?.call && !fourPlayerView.showOver"
            :call="fourPlayerView.call"
            :players="fourPlayerView.room.players"
            class="header-call"
          />
        </div>
        <button
          v-if="fourPlayerView?.hasReview"
          type="button"
          class="header-review-btn"
          @click="reviewOpen = true"
        >
          <ArrowLeftRight :size="15" /><span>换牌记录</span>
        </button>
      </header>

      <div v-if="currentFrame && caption.primary" class="action-banner" role="status" aria-live="polite">
        <span class="caption-primary">{{ caption.primary }}</span>
        <span v-if="caption.next" class="caption-next">{{ caption.next }}</span>
      </div>

      <section class="replay-stage" :class="{ 'four-player': Boolean(fourPlayerView && !fourPlayerView.showOver), zoomed: handsZoomed }">
        <div v-if="loading" class="stage-state" role="status">正在加载回放…</div>
        <div v-else-if="error && !currentFrame" class="stage-state error" role="alert">
          <p>{{ error }}</p>
          <div class="state-actions">
            <button v-if="canRetry" type="button" class="secondary" @click="retry"><RefreshCw :size="16" />重试</button>
            <button type="button" class="back-plain" @click="close(); emit('close')">返回</button>
          </div>
        </div>
        <template v-else-if="fourPlayerView">
          <div v-if="fourPlayerView.showOver && fourPlayerView.result" class="stage-scroll">
            <Results
              readonly
              :room="fourPlayerView.room"
              :seat="fourPlayerView.mySeat"
              :result="fourPlayerView.result"
              :call="fourPlayerView.call"
              :rematch="null"
              :busy="false"
              :has-review="fourPlayerView.hasReview"
              @review="reviewOpen = true"
            />
          </div>
          <template v-else>
            <div class="table-pane" :class="{ tribute: fourPlayerView.showTribute }">
              <TributeTable
                v-if="fourPlayerView.showTribute && fourPlayerView.tribute"
                readonly
                :room="fourPlayerView.room"
                :seat="fourPlayerView.mySeat"
                :hand="fourPlayerView.game.hand"
                :state="fourPlayerView.tribute"
                :deadline="null"
                :busy="false"
              />
              <GameTable
                v-else
                readonly
                :room="fourPlayerView.room"
                :seat="fourPlayerView.mySeat"
                :game="fourPlayerView.game"
                :busy="false"
                :final-play="fourPlayerView.finalPlay"
              />
            </div>
            <section class="open-hands" :class="{ zoomed: handsZoomed }" aria-label="四家明牌">
              <div
                v-for="row in fourPlayerView.openHands"
                :key="row.seat"
                class="hand-row"
                :class="{ self: row.isSelf, active: row.active }"
              >
                <div class="hand-row-meta">
                  <i class="portrait" :class="'cat-' + row.seat" aria-hidden="true" />
                  <strong class="truncate" :title="row.name">{{ row.name }}</strong>
                  <em v-if="row.isSelf" class="tag self-tag">我</em>
                  <em v-if="row.isBot" class="tag bot-mini"><Bot :size="11" aria-hidden="true" />AI</em>
                  <em v-if="row.teamBadge" class="tag" :class="row.teamBadge === '敌' ? 'enemy' : 'ally'">{{ row.teamBadge }}</em>
                  <span class="count-label">
                    <template v-if="row.rank">第{{ row.rank }}名</template>
                    <template v-else>{{ row.count }} 张</template>
                  </span>
                </div>
                <div class="hand-row-cards">
                  <template v-if="row.items.length">
                    <span
                      v-for="item in row.items"
                      :key="cardKey(item.card)"
                      class="open-card-wrap"
                      :class="{ 'given-hint': item.given, 'received-hint': item.received }"
                      :title="cardName(item.card) + (item.given ? '（已贡出提示）' : '')"
                    >
                      <CardView class="compact" :card="item.card" />
                    </span>
                  </template>
                  <span v-else class="empty-hand">已出完</span>
                </div>
              </div>
            </section>
          </template>
        </template>
        <template v-else-if="holdemView">
          <div v-if="holdemView.showOver && holdemView.tournamentResult && detail" class="stage-scroll">
            <HoldemResults
              readonly
              :room="holdemView.room"
              :seat="holdemView.mySeat"
              :result="holdemView.tournamentResult"
              :finished-at="detail.meta.finishedAt"
              :busy="false"
            />
          </div>
          <HoldemTable
            v-else
            readonly
            :state="holdemView.state"
            :room="holdemView.room"
            :seat="holdemView.mySeat"
            :busy="false"
            :live="false"
          />
        </template>

        <div v-if="error && currentFrame" class="inline-error" role="alert">
          <span>{{ error }}</span>
          <button v-if="canRetry" type="button" @click="retry"><RefreshCw :size="14" />重试</button>
        </div>
      </section>

      <footer class="playback-bar" aria-label="回放控制">
        <div class="progress-row">
          <span class="step-label">
            第 {{ totalFrames ? displaySeq + 1 : 0 }} / {{ totalFrames }} 步
          </span>
          <input
            type="range"
            class="scrubber"
            aria-label="回放进度"
            :min="0"
            :max="Math.max(0, totalFrames - 1)"
            :value="displaySeq"
            :disabled="!totalFrames || loading"
            @input="onScrubInput"
            @change="onScrubCommit"
          />
          <span v-if="chunkLoading" class="chunk-status" role="status">加载中…</span>
        </div>
        <div class="controls-row">
          <button type="button" class="ctrl-btn" :disabled="!canPrev || loading" aria-label="上一步" @click="prev">
            <ChevronLeft :size="18" /><span>上一步</span>
          </button>
          <button
            type="button"
            class="ctrl-btn play-btn"
            :disabled="!totalFrames || loading || (!playing && !canNext)"
            :aria-label="playing ? '暂停' : '播放'"
            @click="togglePlay"
          >
            <Pause v-if="playing" :size="18" />
            <Play v-else :size="18" />
            <span>{{ playing ? '暂停' : '播放' }}</span>
          </button>
          <button type="button" class="ctrl-btn" :disabled="!canNext || loading" aria-label="下一步" @click="next">
            <span>下一步</span><ChevronRight :size="18" />
          </button>
          <button
            v-if="fourPlayerView && !fourPlayerView.showOver"
            type="button"
            class="ctrl-btn"
            :aria-pressed="handsZoomed"
            @click="handsZoomed = !handsZoomed"
          >
            <ZoomOut v-if="handsZoomed" :size="16" />
            <ZoomIn v-else :size="16" />
            <span>{{ handsZoomed ? '恢复明牌' : '放大明牌' }}</span>
          </button>
          <button
            type="button"
            class="ctrl-btn"
            :disabled="!detail?.nodes.length"
            :aria-expanded="nodesOpen"
            @click="toggleNodes"
          >
            <ListTree :size="17" /><span>节点</span>
          </button>
        </div>
      </footer>

      <div v-if="nodesOpen && detail" class="drawer-backdrop" @click.self="nodesOpen = false">
        <section class="paper nodes-drawer" aria-label="关键节点">
          <header>
            <h3>关键节点</h3>
            <button type="button" aria-label="关闭节点菜单" @click="nodesOpen = false"><X :size="20" /></button>
          </header>
          <template v-if="detail.meta.mode === 'holdem'">
            <div class="hand-tabs" role="tablist" aria-label="选择手数">
              <button
                v-for="group in holdemHands"
                :key="group.handNumber"
                type="button"
                role="tab"
                :aria-selected="activeHoldemHandNumber === group.handNumber"
                :class="{ active: activeHoldemHandNumber === group.handNumber }"
                @click="selectedHandNumber = group.handNumber"
              >
                第 {{ group.handNumber }} 手
              </button>
              <button
                v-if="holdemOverNode"
                type="button"
                class="over-shortcut"
                @click="selectNode(holdemOverNode)"
              >
                终局结算
              </button>
            </div>
            <ol class="node-list">
              <li v-for="node in activeHoldemHandNodes" :key="node.seq + '-' + node.kind">
                <button
                  type="button"
                  :class="{ current: node.seq === currentSeq }"
                  @click="selectNode(node)"
                >
                  <span class="truncate">{{ node.label }}</span>
                  <small>第 {{ node.seq + 1 }} 步</small>
                </button>
              </li>
            </ol>
          </template>
          <ol v-else class="node-list">
            <li v-for="node in detail.nodes" :key="node.seq + '-' + node.kind">
              <button
                type="button"
                :class="{ current: node.seq === currentSeq }"
                @click="selectNode(node)"
              >
                <span class="truncate">{{ node.label }}</span>
                <small>第 {{ node.seq + 1 }} 步</small>
              </button>
            </li>
          </ol>
        </section>
      </div>

      <div v-if="reviewOpen && fourPlayerView?.tribute" class="drawer-backdrop" @click.self="reviewOpen = false">
        <section class="paper review-overlay" aria-label="本局换牌记录">
          <header>
            <h3>本局换牌记录</h3>
            <button type="button" aria-label="关闭换牌记录" @click="reviewOpen = false"><X :size="20" /></button>
          </header>
          <div class="review-columns">
            <section>
              <h4>贡牌</h4>
              <TransferList
                readonly
                :transfers="fourPlayerView.tribute.gifts"
                :players="fourPlayerView.room.players"
                :seat="fourPlayerView.mySeat"
              />
            </section>
            <section>
              <h4>还贡</h4>
              <TransferList
                readonly
                :transfers="fourPlayerView.tribute.returns"
                :players="fourPlayerView.room.players"
                :seat="fourPlayerView.mySeat"
              />
            </section>
          </div>
        </section>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
dialog.replay-dialog {
  width: 100vw;
  max-width: 100vw;
  height: 100vh;
  height: 100dvh;
  max-height: 100dvh;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  overflow: hidden;
  background: linear-gradient(115deg, #041f1f, #002d29 60%, #002520);
  color: #fff4d5;
}
dialog.replay-dialog::backdrop {
  background: #021413f2;
}
.replay-shell {
  position: relative;
  display: grid;
  grid-template-rows: auto auto minmax(0, 1fr) auto;
  height: 100%;
  width: 100%;
  overflow: hidden;
  padding-top: var(--top);
  padding-left: var(--left);
  padding-right: var(--right);
}
.replay-header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px clamp(10px, 2vw, 20px);
  background: #031e1de6;
  border-bottom: 1px solid #d4b67838;
  min-height: 48px;
}
.back-btn {
  flex: none;
  min-height: 36px;
  padding: 0 10px;
  border-radius: 18px;
  border: 1px solid #edd4984d;
  background: #001d1d77;
  color: var(--gold);
  font-size: 14px;
  font-weight: 600;
}
.header-info {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
  flex: 1;
  font-size: 13px;
}
.replay-pill {
  flex: none;
  padding: 2px 9px;
  border-radius: 99px;
  background: #f6d18b29;
  border: 1px solid #f6d18b88;
  color: var(--gold);
  font-size: 12px;
  font-weight: 700;
}
.mode-title {
  font: 22px/1 var(--brush);
  color: #fff4d5;
}
.meta-badge {
  font-style: normal;
  font-size: 11px;
  font-weight: 650;
  padding: 1px 7px;
  border-radius: 99px;
}
.meta-badge.test { background: #6b4319; color: #ffe7bf; }
.meta-badge.unscored { background: #26483f; color: #d6eadf; }
.meta-time, .holdem-meta {
  color: #cfe0d5;
  font-variant-numeric: tabular-nums;
}
.holdem-meta {
  color: #ffe5a8;
  font-weight: 600;
}
.header-call {
  margin-left: auto;
  color: #ffebb7;
  font-size: 13px;
}
.header-review-btn {
  flex: none;
  min-height: 34px;
  padding: 0 11px;
  border-radius: 17px;
  border: 1px solid #edd49859;
  background: #0b3a33;
  color: var(--gold);
  font-size: 13px;
  font-weight: 600;
}
.action-banner {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 6px 14px;
  padding: 6px clamp(10px, 2vw, 20px);
  background: #082f2ad9;
  border-bottom: 1px solid #d4b67826;
  font-size: 14px;
  text-align: center;
}
.caption-primary {
  color: #fff6dc;
  font-weight: 650;
}
.caption-next {
  color: #ffd98a;
  font-size: 13px;
  padding: 1px 9px;
  border-radius: 99px;
  background: #001a1980;
  border: 1px solid #f0cc7c44;
}
.replay-stage {
  position: relative;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.replay-stage.four-player {
  display: grid;
  grid-template-rows: minmax(180px, 1fr) auto;
  min-height: 0;
}
.table-pane {
  min-height: 0;
  overflow: hidden;
}
.table-pane.tribute {
  overflow-y: auto;
  overscroll-behavior: contain;
}
.stage-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.stage-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 24px;
  font-size: 16px;
  color: #e4eedf;
}
.state-actions {
  display: flex;
  gap: 10px;
}
.state-actions .secondary {
  min-height: 40px;
  padding: 0 18px;
  font-size: 15px;
}
.back-plain {
  min-height: 40px;
  padding: 0 16px;
  border-radius: 10px;
  border: 1px solid #d7be8566;
  color: var(--gold);
}
.inline-error {
  position: absolute;
  left: 50%;
  bottom: 10px;
  transform: translateX(-50%);
  z-index: 8;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 7px 14px;
  border-radius: 99px;
  background: #3b1714f0;
  border: 1px solid #f0a17b88;
  color: #ffece4;
  font-size: 13px;
}
.inline-error button {
  color: #ffd988;
  font-weight: 650;
}

/* 四家明牌面板 */
.open-hands {
  display: grid;
  gap: 4px;
  padding: 6px clamp(8px, 1.8vw, 18px);
  background: #021c1be8;
  border-top: 1px solid #d4b6783d;
  max-height: 36dvh;
  overflow-y: auto;
  overscroll-behavior: contain;
  --w: clamp(24px, 3.1vw, 34px);
}
.open-hands.zoomed {
  max-height: 48dvh;
  --w: clamp(34px, 5vw, 48px);
}
.hand-row {
  display: grid;
  grid-template-columns: minmax(112px, 168px) minmax(0, 1fr);
  align-items: center;
  gap: 8px;
  padding: 3px 8px;
  border-radius: 10px;
  background: #09302bcc;
  border: 1px solid transparent;
}
.hand-row.self {
  background: #114338d9;
  border-color: #7cc49b55;
}
.hand-row.active {
  border-color: #f6cf7e99;
}
.hand-row-meta {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-size: 12px;
}
.hand-row-meta .portrait {
  width: 24px;
}
.hand-row-meta strong {
  color: #fff4d8;
}
.tag {
  flex: none;
  font-style: normal;
  font-size: 10px;
  font-weight: 700;
  padding: 0 4px;
  border-radius: 4px;
  line-height: 1.5;
}
.self-tag { background: #1a6d56; color: #fff; }
.bot-mini { display: inline-flex; align-items: center; gap: 1px; background: #f6d18b29; color: #ffe29f; }
.tag.ally { background: #1a6e54; color: #eafff2; }
.tag.enemy { background: #8c2f23; color: #ffe7e1; }
.count-label {
  margin-left: auto;
  flex: none;
  color: #cbe0d3;
  font-variant-numeric: tabular-nums;
}
.hand-row-cards {
  display: flex;
  align-items: center;
  gap: 2px;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  padding-block: 1px;
}
.open-card-wrap {
  flex: none;
  display: inline-flex;
}
.open-card-wrap.given-hint {
  opacity: .42;
  filter: grayscale(1);
}
.open-card-wrap.received-hint :deep(.face) {
  box-shadow: inset 0 0 0 1.5px #f2b944, 0 0 6px #f5c05855;
}
.empty-hand {
  font-size: 12px;
  color: #9ec0b3;
}

/* 底部固定播放条 */
.playback-bar {
  position: relative;
  z-index: 6;
  display: grid;
  gap: 6px;
  padding: 8px clamp(10px, 2vw, 20px) calc(8px + var(--bottom));
  background: #021817f5;
  border-top: 1px solid #d4b67848;
}
.progress-row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.step-label {
  flex: none;
  font-size: 13px;
  font-weight: 650;
  color: var(--gold);
  font-variant-numeric: tabular-nums;
  min-width: 7.5em;
}
.scrubber {
  flex: 1;
  height: 22px;
  accent-color: #ebb95d;
  cursor: pointer;
}
.chunk-status {
  flex: none;
  font-size: 12px;
  color: #c5ded3;
}
.controls-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ctrl-btn {
  min-height: 36px;
  padding: 0 13px;
  border-radius: 18px;
  border: 1px solid #d8be8554;
  background: #0a342f;
  color: #fff3d2;
  font-size: 13px;
  font-weight: 600;
}
.ctrl-btn:disabled {
  opacity: .42;
}
.ctrl-btn.play-btn {
  min-width: 92px;
  border-color: #e6b85c;
  background: linear-gradient(#d84c30, #b62e1e);
  color: #fff8e2;
}
.ctrl-btn[aria-pressed='true'] {
  border-color: var(--gold);
  background: #175c4b;
  color: var(--gold);
}

/* 节点抽屉 & 换牌记录弹层 */
.drawer-backdrop {
  position: absolute;
  inset: 0;
  z-index: 20;
  display: grid;
  place-items: center;
  padding: 16px;
  background: #01100fb8;
}
.nodes-drawer, .review-overlay {
  width: min(94vw, 520px);
  max-height: min(78dvh, 620px);
  padding: 18px 22px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: hidden;
}
.review-overlay {
  width: min(94vw, 820px);
}
.nodes-drawer header, .review-overlay header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.nodes-drawer h3, .review-overlay h3 {
  font: 26px/1.2 var(--brush);
  color: var(--ink);
}
.hand-tabs {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  padding-bottom: 4px;
  flex: none;
}
.hand-tabs button {
  flex: none;
  min-height: 32px;
  padding: 0 11px;
  border-radius: 16px;
  border: 1px solid var(--line);
  background: #fffcf2;
  color: var(--ink);
  font-size: 13px;
  font-weight: 600;
}
.hand-tabs button.active {
  background: #145e4c;
  border-color: #145e4c;
  color: #fff6dc;
}
.hand-tabs button.over-shortcut {
  border-color: #b75a2a;
  color: #96381c;
}
.node-list {
  overflow-y: auto;
  overscroll-behavior: contain;
  display: grid;
  gap: 4px;
}
.node-list button {
  width: 100%;
  justify-content: space-between;
  min-height: 40px;
  padding: 6px 10px;
  border-radius: 10px;
  border: 1px solid #e2cfa9;
  background: #fffdf6;
  color: var(--ink);
  font-size: 14px;
  font-weight: 600;
  text-align: left;
}
.node-list button.current {
  background: #def0e2;
  border-color: #1a6d56;
  color: #0d4a3a;
}
.node-list small {
  flex: none;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.review-columns {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  overflow-y: auto;
}
.review-columns h4 {
  margin: 0 0 6px;
  padding-bottom: 4px;
  border-bottom: 1px solid var(--line);
  color: #89521d;
  font-size: 15px;
}

/* 390×844 竖屏窄屏适配 */
@media (max-width: 600px) {
  .replay-header { padding: 6px 8px; gap: 6px; min-height: 42px; }
  .back-btn span, .header-review-btn span { display: none; }
  .back-btn, .header-review-btn { width: 34px; padding: 0; }
  .mode-title { font-size: 19px; }
  .header-info { font-size: 12px; gap: 5px; }
  .meta-time { display: none; }
  .action-banner { font-size: 12px; padding: 4px 8px; gap: 4px 8px; }
  .caption-next { font-size: 11px; }
  .open-hands {
    padding: 5px 6px;
    gap: 3px;
    max-height: 39dvh;
    --w: 25px;
  }
  .open-hands.zoomed {
    max-height: 52dvh;
    --w: 36px;
  }
  .hand-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 3px;
    padding: 4px 6px;
  }
  .hand-row-meta .portrait { width: 20px; }
  .playback-bar { padding: 6px 8px calc(6px + var(--bottom)); gap: 5px; }
  .ctrl-btn { min-height: 34px; padding: 0 10px; font-size: 12px; }
  .ctrl-btn.play-btn { min-width: 76px; }
  .review-columns { grid-template-columns: minmax(0, 1fr); }
}

/* 844×390 横屏矮屏适配 */
@media (max-height: 460px) and (orientation: landscape) {
  .replay-header { min-height: 36px; padding: 3px 10px; }
  .back-btn, .header-review-btn { min-height: 30px; font-size: 12px; }
  .mode-title { font-size: 18px; }
  .header-info { font-size: 11px; gap: 6px; }
  .action-banner { padding: 3px 10px; font-size: 12px; }
  .caption-next { font-size: 11px; }
  .replay-stage.four-player {
    grid-template-rows: minmax(0, 1fr);
    grid-template-columns: minmax(0, 1.12fr) minmax(260px, 0.88fr);
  }
  .replay-stage.four-player.zoomed {
    grid-template-columns: minmax(0, 0.85fr) minmax(300px, 1.15fr);
  }
  .open-hands {
    max-height: none;
    height: 100%;
    border-top: 0;
    border-left: 1px solid #d4b6783d;
    padding: 4px 6px;
    gap: 3px;
    --w: 24px;
  }
  .open-hands.zoomed {
    max-height: none;
    --w: 34px;
  }
  .hand-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 2px;
    padding: 3px 6px;
  }
  .hand-row-meta { font-size: 11px; }
  .hand-row-meta .portrait { width: 18px; }
  .playback-bar {
    padding: 4px 10px calc(4px + var(--bottom));
    gap: 3px;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
  }
  .progress-row { gap: 8px; }
  .step-label { font-size: 12px; min-width: 6.8em; }
  .ctrl-btn { min-height: 30px; padding: 0 9px; font-size: 12px; }
  .ctrl-btn.play-btn { min-width: 72px; }
}
</style>
