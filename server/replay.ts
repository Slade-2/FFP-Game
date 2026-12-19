import { randomBytes } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { GameMode, GamePhase, RoomMode, TableAction, TablePlay } from './game';
import type { HoldemHandContext, HoldemTournamentObserver, TournamentResult } from './holdem';
import type {
  HoldemAction,
  HoldemActionInfo,
  HoldemBlindsInfo,
  HoldemHand,
  HoldemHandObserver,
  HoldemStreetInfo,
} from './holdemHand';
import type { Standing } from './holdemRules';
import type { RoomKind } from './room';
import type { Card, PlayType } from './rules';
import type { TributePlan, TributeState } from './tribute';

export const REPLAY_SCHEMA_VERSION = 1 as const;
export const REPLAY_RETENTION_LIMIT = 20;
export const MAX_CHUNK_FRAMES = 64;
export const MAX_CHUNK_RAW_BYTES = 128 * 1024;
export const MAX_CHUNK_DECOMPRESS_BYTES = 128 * 1024;
export const MAX_REPLAY_RAW_BYTES = 32 * 1024 * 1024;
export const MAX_REPLAY_ARCHIVE_BYTES = 4 * 1024 * 1024;
export const DEFAULT_REPLAY_BUDGET_BYTES = 512 * 1024 * 1024;
export const REPLAY_ROW_OVERHEAD_BYTES = 4 * 1024;

export type ReplaySource = 'human' | 'bot' | 'timeout' | 'system';

export interface ReplaySeatInfo {
  seat: number;
  nickname: string;
  isBot: boolean;
  score?: number;
}

export interface ReplayMeta {
  schemaVersion: typeof REPLAY_SCHEMA_VERSION;
  replayId: string;
  mode: RoomMode;
  roomId: string;
  roomKind: RoomKind;
  scored: boolean;
  startedAt: number;
  finishedAt: number;
  seats: ReplaySeatInfo[];
}

export interface ReplayChunkIndex {
  part: number;
  startSeq: number;
  endSeq: number;
  frameCount: number;
}

export type ReplayNodeKind =
  | 'start'
  | 'tribute'
  | 'call'
  | 'call-reveal'
  | 'rank'
  | 'final-play'
  | 'over'
  | 'hand-start'
  | 'flop'
  | 'turn'
  | 'river'
  | 'allin'
  | 'hand-result'
  | 'elimination'
  | 'tournament-over';

export interface ReplayNode {
  seq: number;
  kind: ReplayNodeKind;
  label: string;
  handNumber?: number;
  street?: HoldemStreet;
  seat?: number;
}

export interface ReplayCatalog {
  totalFrames: number;
  chunks: ReplayChunkIndex[];
  nodes: ReplayNode[];
}

export interface ReplayTransfer {
  from: number;
  to: number | null;
  card: number;
}

export interface ReplayTributeState extends TributePlan {
  stage: TributeState['stage'];
  gifts: ReplayTransfer[];
  returns: ReplayTransfer[];
  actors: number[];
  pickOrder: number[];
}

export interface ReplayTablePlay {
  seat: number;
  cards: number[];
  type: PlayType;
}

export interface ReplayTableAction {
  seat: number;
  kind: 'play' | 'pass';
  cards: number[];
  type: PlayType | null;
}

export interface ReplayCallInfo {
  callerSeat: number;
  card: number;
  holderSeat: number;
  selfCall: boolean;
  revealed: boolean;
}

export interface ReplayScoreTotal {
  seat: number;
  nickname: string;
  score: number;
}

export interface FourPlayerReplayResult {
  rankings: number[];
  rankedCount: number;
  scoreChanges: number[];
  totals: ReplayScoreTotal[];
  remainingHands: number[][];
  lastPlay: ReplayTablePlay;
  nextTribute: TributePlan | null;
  finishedAt: number;
}

export type FourPlayerActionKind =
  | 'deal'
  | 'tribute-give'
  | 'tribute-open'
  | 'tribute-take'
  | 'tribute-return'
  | 'tribute-pick'
  | 'call-request'
  | 'call'
  | 'play'
  | 'pass'
  | 'over';

export interface FourPlayerActionParams {
  cards?: number[];
  playType?: PlayType;
  rank?: number;
  roundReset?: boolean;
  nextLeadSeat?: number;
  card?: number;
  holderSeat?: number;
  selfCall?: boolean;
  callRevealed?: boolean;
  isFinalPlay?: boolean;
  fromStage?: TributeState['stage'];
  toStage?: TributeState['stage'];
}

export interface FourPlayerReplayFrame {
  kind: 'four-player';
  seq: number;
  phase: GamePhase;
  action: FourPlayerActionKind;
  actorSeat: number | null;
  source: ReplaySource;
  nextActors: number[];
  params?: FourPlayerActionParams;
  names?: Record<number, string>;
  hands: number[][];
  cardCounts: number[];
  table: ReplayTablePlay | null;
  tableActions: (ReplayTableAction | null)[];
  rankings: number[];
  isLead: boolean;
  mustIncludeDiamondFour: boolean;
  call: ReplayCallInfo | null;
  tribute: ReplayTributeState | null;
  finalPlay?: ReplayTablePlay | null;
  result?: FourPlayerReplayResult | null;
}

export type HoldemStreet = 'preflop' | 'flop' | 'turn' | 'river';

export interface HoldemReplayPlayer {
  seat: number;
  startingChips: number;
  chips: number;
  bet: number;
  committed: number;
  action: HoldemAction | null;
  folded: boolean;
  allIn: boolean;
  rank: number | null;
  cards: number[];
}

export interface HoldemReplayAward {
  amount: number;
  winners: { seat: number; amount: number }[];
  hand: string | null;
}

export interface HoldemReplayHandResult {
  showdown: boolean;
  awards: HoldemReplayAward[];
  refund: { seat: number; amount: number } | null;
}

export type HoldemActionKind =
  | 'deal'
  | 'blinds'
  | 'fold'
  | 'check'
  | 'call'
  | 'raise'
  | 'allin'
  | 'street'
  | 'hand-result'
  | 'tournament-over';

export interface HoldemActionParams {
  smallSeat?: number;
  smallPosted?: number;
  bigSeat?: number;
  bigPosted?: number;
  nominalSmall?: number;
  nominalBig?: number;
  requestedAction?: HoldemAction;
  effectiveAction?: HoldemAction;
  payment?: number;
  betAfter?: number;
  allIn?: boolean;
  calledAllIn?: boolean;
  autoRunout?: boolean;
  dealtCards?: number[];
  eliminated?: { seat: number; rank: number; scoreChange: number }[];
}

export interface HoldemReplayFrame {
  kind: 'holdem';
  seq: number;
  phase: HoldemStreet | 'hand-over' | 'over';
  action: HoldemActionKind;
  actorSeat: number | null;
  source: ReplaySource;
  nextActors: number[];
  params?: HoldemActionParams;
  handNumber: number;
  street: HoldemStreet;
  level: number;
  small: number;
  big: number;
  button: number;
  smallSeat: number;
  bigSeat: number;
  board: number[];
  pots: number[];
  actor: number | null;
  players: HoldemReplayPlayer[];
  handResult: HoldemReplayHandResult | null;
  tournamentResult?: TournamentResult;
}

export type ReplayFrame = FourPlayerReplayFrame | HoldemReplayFrame;

export interface ReplayMemberSummary {
  rank: number | null;
  humanRank?: number | null;
  scoreChange: number;
  playerCount: number;
}

export interface ReplayArchiveMember {
  owner: string;
  seat: number;
  summary: ReplayMemberSummary;
}

export interface SealedReplayChunk {
  part: number;
  startSeq: number;
  endSeq: number;
  frameCount: number;
  rawBytes: number;
  compressedBytes: number;
  payload: Buffer;
}

export interface ReplayArchiveInput {
  meta: ReplayMeta;
  catalog: ReplayCatalog;
  chunks: SealedReplayChunk[];
  members: ReplayArchiveMember[];
  matchId: number | null;
  rawBytes: number;
  totalBytes: number;
  metaJson: string;
  catalogJson: string;
}

export interface ReplayListItem {
  replayId: string;
  matchId: number | null;
  mode: RoomMode;
  roomKind: RoomKind;
  scored: boolean;
  finishedAt: number;
  frameCount: number;
  seat: number;
  rank: number | null;
  humanRank?: number | null;
  scoreChange: number;
  playerCount: number;
}

export interface ReplayDetailPayload {
  schemaVersion: typeof REPLAY_SCHEMA_VERSION;
  replayId: string;
  mySeat: number;
  meta: ReplayMeta;
  totalFrames: number;
  chunks: ReplayChunkIndex[];
  nodes: ReplayNode[];
}

export interface ReplayChunkPayload {
  replayId: string;
  part: number;
  startSeq: number;
  endSeq: number;
  frames: ReplayFrame[];
}

export interface ReplayStatusPayload {
  mode: RoomMode;
  finishedAt: number;
  replayId: string | null;
}

export function generateReplayId(): string {
  return 'rp_' + randomBytes(16).toString('hex');
}

export function isValidReplayId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(value);
}

export function encodeCard(card: Card): number {
  if (!Number.isInteger(card.r) || card.r < 0 || card.r > 12 || !Number.isInteger(card.s) || card.s < 0 || card.s > 3) {
    throw new Error('无效牌面编码');
  }
  return card.r * 4 + card.s;
}

export function decodeCard(key: number): Card {
  if (!Number.isInteger(key) || key < 0 || key > 51) {
    throw new Error('无效牌面编号');
  }
  return { r: Math.floor(key / 4), s: key % 4 };
}

export function encodeCards(cards: readonly Card[]): number[] {
  return cards.map(encodeCard);
}

export function decodeCards(keys: readonly number[]): Card[] {
  return keys.map(decodeCard);
}

export function encodeTablePlay(play: TablePlay | null): ReplayTablePlay | null {
  if (!play) return null;
  return {
    seat: play.seat,
    cards: encodeCards(play.cards),
    type: play.type,
  };
}

export function encodeTableAction(action: TableAction | null): ReplayTableAction | null {
  if (!action) return null;
  return {
    seat: action.seat,
    kind: action.kind,
    cards: encodeCards(action.cards),
    type: action.type,
  };
}

export function encodeTributeState(state: TributeState | null): ReplayTributeState | null {
  if (!state) return null;
  return {
    stage: state.stage,
    winners: [...state.winners],
    losers: [...state.losers],
    giveCount: state.giveCount,
    returnCount: state.returnCount,
    actors: [...state.actors],
    pickOrder: [...state.pickOrder],
    gifts: state.gifts.map(item => ({ from: item.from, to: item.to, card: encodeCard(item.card) })),
    returns: state.returns.map(item => ({ from: item.from, to: item.to, card: encodeCard(item.card) })),
  };
}

export function cloneTributePlan(plan: TributePlan | null): TributePlan | null {
  if (!plan) return null;
  return {
    winners: [...plan.winners],
    losers: [...plan.losers],
    giveCount: plan.giveCount,
    returnCount: plan.returnCount,
  };
}

export function sanitizeTournamentResult(result: TournamentResult): TournamentResult {
  return result.map(row => ({
    seat: row.seat,
    nickname: String(row.nickname),
    rank: row.rank,
    scoreChange: row.scoreChange,
    ...(row.isBot ? { isBot: true } : {}),
    ...(row.humanRank !== undefined ? { humanRank: row.humanRank } : {}),
  }));
}

export function sanitizeMeta(raw: unknown): ReplayMeta {
  if (!raw || typeof raw !== 'object') throw new Error('元数据损坏');
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== REPLAY_SCHEMA_VERSION) throw new Error('不支持的回放版本');
  if (!isValidReplayId(obj.replayId)) throw new Error('回放编号无效');
  const mode = obj.mode;
  if (mode !== 'dahua' && mode !== 'dapengyou' && mode !== 'tribute' && mode !== 'holdem') {
    throw new Error('玩法无效');
  }
  const roomKind = obj.roomKind;
  if (roomKind !== 'normal' && roomKind !== 'test') throw new Error('房间类型无效');
  if (typeof obj.roomId !== 'string' || obj.roomId.length > 16) throw new Error('房号无效');
  if (typeof obj.scored !== 'boolean') throw new Error('计分标记无效');
  if (typeof obj.startedAt !== 'number' || !Number.isFinite(obj.startedAt)) throw new Error('开始时间无效');
  if (typeof obj.finishedAt !== 'number' || !Number.isFinite(obj.finishedAt)) throw new Error('结束时间无效');
  if (!Array.isArray(obj.seats) || obj.seats.length < 2 || obj.seats.length > 6) throw new Error('座位表无效');
  const seats: ReplaySeatInfo[] = obj.seats.map((entry) => {
    if (!entry || typeof entry !== 'object') throw new Error('座位项无效');
    const s = entry as Record<string, unknown>;
    if (!Number.isInteger(s.seat) || (s.seat as number) < 0 || (s.seat as number) >= 6) throw new Error('座号无效');
    if (typeof s.nickname !== 'string') throw new Error('昵称无效');
    if (typeof s.isBot !== 'boolean') throw new Error('机器人标记无效');
    const seatInfo: ReplaySeatInfo = {
      seat: s.seat as number,
      nickname: s.nickname,
      isBot: s.isBot,
    };
    if (typeof s.score === 'number' && Number.isFinite(s.score)) {
      seatInfo.score = s.score;
    }
    return seatInfo;
  });
  return {
    schemaVersion: REPLAY_SCHEMA_VERSION,
    replayId: obj.replayId,
    mode,
    roomId: obj.roomId,
    roomKind,
    scored: obj.scored,
    startedAt: obj.startedAt,
    finishedAt: obj.finishedAt,
    seats,
  };
}

export function sanitizeCatalog(raw: unknown): ReplayCatalog {
  if (!raw || typeof raw !== 'object') throw new Error('目录损坏');
  const obj = raw as Record<string, unknown>;
  if (!Number.isInteger(obj.totalFrames) || (obj.totalFrames as number) <= 0) throw new Error('总步数无效');
  const totalFrames = obj.totalFrames as number;
  if (!Array.isArray(obj.chunks) || obj.chunks.length === 0) throw new Error('分块目录无效');
  let expectedSeq = 0;
  const chunks: ReplayChunkIndex[] = obj.chunks.map((entry, idx) => {
    if (!entry || typeof entry !== 'object') throw new Error('分块索引无效');
    const c = entry as Record<string, unknown>;
    if (c.part !== idx) throw new Error('块号不连续');
    if (!Number.isInteger(c.startSeq) || !Number.isInteger(c.endSeq) || !Number.isInteger(c.frameCount)) {
      throw new Error('步号范围无效');
    }
    const startSeq = c.startSeq as number;
    const endSeq = c.endSeq as number;
    const frameCount = c.frameCount as number;
    if (startSeq !== expectedSeq || endSeq < startSeq || frameCount !== endSeq - startSeq + 1) {
      throw new Error('步号不连续');
    }
    expectedSeq = endSeq + 1;
    return { part: idx, startSeq, endSeq, frameCount };
  });
  if (expectedSeq !== totalFrames) throw new Error('分块未覆盖全部步骤');
  if (!Array.isArray(obj.nodes)) throw new Error('节点目录无效');
  const nodes: ReplayNode[] = obj.nodes.map((entry) => {
    if (!entry || typeof entry !== 'object') throw new Error('节点项无效');
    const n = entry as Record<string, unknown>;
    if (!Number.isInteger(n.seq) || (n.seq as number) < 0 || (n.seq as number) >= totalFrames) {
      throw new Error('节点步号越界');
    }
    if (typeof n.kind !== 'string' || typeof n.label !== 'string') throw new Error('节点字段无效');
    const node: ReplayNode = {
      seq: n.seq as number,
      kind: n.kind as ReplayNodeKind,
      label: n.label,
    };
    if (Number.isInteger(n.handNumber)) node.handNumber = n.handNumber as number;
    if (n.street === 'preflop' || n.street === 'flop' || n.street === 'turn' || n.street === 'river') {
      node.street = n.street;
    }
    if (Number.isInteger(n.seat)) node.seat = n.seat as number;
    return node;
  });
  return { totalFrames, chunks, nodes };
}

const VALID_SOURCES = new Set<string>(['human', 'bot', 'timeout', 'system']);

function isCardKeyList(value: unknown): value is number[] {
  return Array.isArray(value) && value.every(item => Number.isInteger(item) && item >= 0 && item <= 51);
}

function validateSeatArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every(item => Number.isInteger(item) && item >= 0 && item < 6);
}

function sanitizeFourPlayerFrame(obj: Record<string, unknown>, expectedSeq: number): FourPlayerReplayFrame {
  if (obj.seq !== expectedSeq) throw new Error('帧步号不连续');
  if (typeof obj.phase !== 'string' || typeof obj.action !== 'string') throw new Error('帧阶段或动作无效');
  if (obj.actorSeat !== null && (!Number.isInteger(obj.actorSeat) || (obj.actorSeat as number) < 0 || (obj.actorSeat as number) > 3)) {
    throw new Error('执行座位无效');
  }
  if (typeof obj.source !== 'string' || !VALID_SOURCES.has(obj.source)) throw new Error('动作来源无效');
  if (!validateSeatArray(obj.nextActors)) throw new Error('后续行动席无效');
  if (!Array.isArray(obj.hands) || obj.hands.length !== 4 || !obj.hands.every(isCardKeyList)) {
    throw new Error('手牌数据无效');
  }
  if (!Array.isArray(obj.cardCounts) || obj.cardCounts.length !== 4 || !obj.cardCounts.every(n => Number.isInteger(n) && n >= 0)) {
    throw new Error('手牌张数无效');
  }
  if (!Array.isArray(obj.tableActions) || obj.tableActions.length !== 4) throw new Error('桌面动作无效');
  if (!validateSeatArray(obj.rankings)) throw new Error('名次数据无效');
  const frame: FourPlayerReplayFrame = {
    kind: 'four-player',
    seq: expectedSeq,
    phase: obj.phase as GamePhase,
    action: obj.action as FourPlayerActionKind,
    actorSeat: obj.actorSeat as number | null,
    source: obj.source as ReplaySource,
    nextActors: [...(obj.nextActors as number[])],
    hands: (obj.hands as number[][]).map(h => [...h]),
    cardCounts: [...(obj.cardCounts as number[])],
    table: obj.table ? sanitizeReplayTablePlay(obj.table) : null,
    tableActions: (obj.tableActions as unknown[]).map(a => a ? sanitizeReplayTableAction(a) : null),
    rankings: [...(obj.rankings as number[])],
    isLead: Boolean(obj.isLead),
    mustIncludeDiamondFour: Boolean(obj.mustIncludeDiamondFour),
    call: obj.call ? sanitizeCallInfo(obj.call) : null,
    tribute: obj.tribute ? sanitizeReplayTributeState(obj.tribute) : null,
  };
  if (obj.params && typeof obj.params === 'object') {
    frame.params = sanitizeFourPlayerParams(obj.params as Record<string, unknown>);
  }
  if (obj.names && typeof obj.names === 'object') {
    const names: Record<number, string> = {};
    for (const [k, v] of Object.entries(obj.names as Record<string, unknown>)) {
      const seat = Number(k);
      if (Number.isInteger(seat) && seat >= 0 && seat < 4 && typeof v === 'string') {
        names[seat] = v;
      }
    }
    if (Object.keys(names).length > 0) frame.names = names;
  }
  if (obj.finalPlay !== undefined) {
    frame.finalPlay = obj.finalPlay ? sanitizeReplayTablePlay(obj.finalPlay) : null;
  }
  if (obj.result !== undefined) {
    frame.result = obj.result ? sanitizeFourPlayerResult(obj.result) : null;
  }
  return frame;
}

function sanitizeReplayTablePlay(raw: unknown): ReplayTablePlay {
  if (!raw || typeof raw !== 'object') throw new Error('桌面出牌无效');
  const obj = raw as Record<string, unknown>;
  if (!Number.isInteger(obj.seat) || !isCardKeyList(obj.cards) || typeof obj.type !== 'string') {
    throw new Error('桌面出牌字段无效');
  }
  return { seat: obj.seat as number, cards: [...obj.cards], type: obj.type as PlayType };
}

function sanitizeReplayTableAction(raw: unknown): ReplayTableAction {
  if (!raw || typeof raw !== 'object') throw new Error('桌面动作项无效');
  const obj = raw as Record<string, unknown>;
  if (!Number.isInteger(obj.seat) || (obj.kind !== 'play' && obj.kind !== 'pass') || !isCardKeyList(obj.cards)) {
    throw new Error('桌面动作字段无效');
  }
  return {
    seat: obj.seat as number,
    kind: obj.kind,
    cards: [...obj.cards],
    type: typeof obj.type === 'string' ? obj.type as PlayType : null,
  };
}

function sanitizeCallInfo(raw: unknown): ReplayCallInfo {
  if (!raw || typeof raw !== 'object') throw new Error('叫牌信息无效');
  const obj = raw as Record<string, unknown>;
  if (!Number.isInteger(obj.callerSeat) || !Number.isInteger(obj.card) || (obj.card as number) < 0 || (obj.card as number) > 51
    || !Number.isInteger(obj.holderSeat) || typeof obj.selfCall !== 'boolean' || typeof obj.revealed !== 'boolean') {
    throw new Error('叫牌字段无效');
  }
  return {
    callerSeat: obj.callerSeat as number,
    card: obj.card as number,
    holderSeat: obj.holderSeat as number,
    selfCall: obj.selfCall,
    revealed: obj.revealed,
  };
}

function sanitizeReplayTransfer(raw: unknown): ReplayTransfer {
  if (!raw || typeof raw !== 'object') throw new Error('换牌项无效');
  const obj = raw as Record<string, unknown>;
  if (!Number.isInteger(obj.from) || (obj.to !== null && !Number.isInteger(obj.to))
    || !Number.isInteger(obj.card) || (obj.card as number) < 0 || (obj.card as number) > 51) {
    throw new Error('换牌字段无效');
  }
  return { from: obj.from as number, to: obj.to as number | null, card: obj.card as number };
}

function sanitizeReplayTributeState(raw: unknown): ReplayTributeState {
  if (!raw || typeof raw !== 'object') throw new Error('换牌状态无效');
  const obj = raw as Record<string, unknown>;
  if (obj.stage !== 'give' && obj.stage !== 'take' && obj.stage !== 'return' && obj.stage !== 'pick' && obj.stage !== 'done') {
    throw new Error('换牌阶段无效');
  }
  if (!validateSeatArray(obj.winners) || !validateSeatArray(obj.losers) || !validateSeatArray(obj.actors)
    || !validateSeatArray(obj.pickOrder) || !Number.isInteger(obj.giveCount) || !Number.isInteger(obj.returnCount)
    || !Array.isArray(obj.gifts) || !Array.isArray(obj.returns)) {
    throw new Error('换牌状态字段无效');
  }
  return {
    stage: obj.stage,
    winners: [...obj.winners],
    losers: [...obj.losers],
    giveCount: obj.giveCount as number,
    returnCount: obj.returnCount as number,
    actors: [...obj.actors],
    pickOrder: [...obj.pickOrder],
    gifts: obj.gifts.map(sanitizeReplayTransfer),
    returns: obj.returns.map(sanitizeReplayTransfer),
  };
}

function sanitizeTributePlan(raw: unknown): TributePlan {
  if (!raw || typeof raw !== 'object') throw new Error('下局贡牌计划无效');
  const obj = raw as Record<string, unknown>;
  if (!validateSeatArray(obj.winners) || !validateSeatArray(obj.losers)
    || !Number.isInteger(obj.giveCount) || !Number.isInteger(obj.returnCount)) {
    throw new Error('下局贡牌计划字段无效');
  }
  return {
    winners: [...obj.winners],
    losers: [...obj.losers],
    giveCount: obj.giveCount as number,
    returnCount: obj.returnCount as number,
  };
}

function sanitizeFourPlayerResult(raw: unknown): FourPlayerReplayResult {
  if (!raw || typeof raw !== 'object') throw new Error('结算数据无效');
  const obj = raw as Record<string, unknown>;
  if (!validateSeatArray(obj.rankings) || !Number.isInteger(obj.rankedCount)
    || !Array.isArray(obj.scoreChanges) || !obj.scoreChanges.every(n => typeof n === 'number' && Number.isFinite(n))
    || !Array.isArray(obj.totals)
    || !Array.isArray(obj.remainingHands) || obj.remainingHands.length !== 4 || !obj.remainingHands.every(isCardKeyList)
    || typeof obj.finishedAt !== 'number' || !Number.isFinite(obj.finishedAt)) {
    throw new Error('结算字段无效');
  }
  const totals: ReplayScoreTotal[] = obj.totals.map((item) => {
    if (!item || typeof item !== 'object') throw new Error('总分项无效');
    const t = item as Record<string, unknown>;
    if (!Number.isInteger(t.seat) || typeof t.nickname !== 'string' || typeof t.score !== 'number') {
      throw new Error('总分字段无效');
    }
    return { seat: t.seat as number, nickname: t.nickname, score: t.score };
  });
  return {
    rankings: [...obj.rankings],
    rankedCount: obj.rankedCount as number,
    scoreChanges: [...(obj.scoreChanges as number[])],
    totals,
    remainingHands: (obj.remainingHands as number[][]).map(h => [...h]),
    lastPlay: sanitizeReplayTablePlay(obj.lastPlay),
    nextTribute: obj.nextTribute ? sanitizeTributePlan(obj.nextTribute) : null,
    finishedAt: obj.finishedAt,
  };
}

function sanitizeFourPlayerParams(raw: Record<string, unknown>): FourPlayerActionParams {
  const out: FourPlayerActionParams = {};
  if (isCardKeyList(raw.cards)) out.cards = [...raw.cards];
  if (typeof raw.playType === 'string') out.playType = raw.playType as PlayType;
  if (Number.isInteger(raw.rank)) out.rank = raw.rank as number;
  if (typeof raw.roundReset === 'boolean') out.roundReset = raw.roundReset;
  if (Number.isInteger(raw.nextLeadSeat)) out.nextLeadSeat = raw.nextLeadSeat as number;
  if (Number.isInteger(raw.card) && (raw.card as number) >= 0 && (raw.card as number) <= 51) out.card = raw.card as number;
  if (Number.isInteger(raw.holderSeat)) out.holderSeat = raw.holderSeat as number;
  if (typeof raw.selfCall === 'boolean') out.selfCall = raw.selfCall;
  if (typeof raw.callRevealed === 'boolean') out.callRevealed = raw.callRevealed;
  if (typeof raw.isFinalPlay === 'boolean') out.isFinalPlay = raw.isFinalPlay;
  if (typeof raw.fromStage === 'string') out.fromStage = raw.fromStage as TributeState['stage'];
  if (typeof raw.toStage === 'string') out.toStage = raw.toStage as TributeState['stage'];
  return out;
}

function sanitizeHoldemFrame(obj: Record<string, unknown>, expectedSeq: number): HoldemReplayFrame {
  if (obj.seq !== expectedSeq) throw new Error('帧步号不连续');
  if (typeof obj.phase !== 'string' || typeof obj.action !== 'string') throw new Error('德州帧阶段无效');
  if (obj.actorSeat !== null && (!Number.isInteger(obj.actorSeat) || (obj.actorSeat as number) < 0 || (obj.actorSeat as number) >= 6)) {
    throw new Error('德州执行座位无效');
  }
  if (typeof obj.source !== 'string' || !VALID_SOURCES.has(obj.source)) throw new Error('动作来源无效');
  if (!validateSeatArray(obj.nextActors)) throw new Error('后续行动席无效');
  if (!Number.isInteger(obj.handNumber) || (obj.handNumber as number) < 1) throw new Error('手号无效');
  if (obj.street !== 'preflop' && obj.street !== 'flop' && obj.street !== 'turn' && obj.street !== 'river') {
    throw new Error('街阶段无效');
  }
  if (!Number.isInteger(obj.level) || !Number.isInteger(obj.small) || !Number.isInteger(obj.big)
    || !Number.isInteger(obj.button) || !Number.isInteger(obj.smallSeat) || !Number.isInteger(obj.bigSeat)) {
    throw new Error('德州盲注或庄位无效');
  }
  if (!isCardKeyList(obj.board) || obj.board.length > 5) throw new Error('公共牌无效');
  if (!Array.isArray(obj.pots) || !obj.pots.every(n => Number.isInteger(n) && n >= 0)) throw new Error('奖池无效');
  if (obj.actor !== null && (!Number.isInteger(obj.actor) || (obj.actor as number) < 0 || (obj.actor as number) >= 6)) {
    throw new Error('当前行动席无效');
  }
  if (!Array.isArray(obj.players) || obj.players.length < 2 || obj.players.length > 6) throw new Error('德州玩家列表无效');
  const players: HoldemReplayPlayer[] = obj.players.map((item) => {
    if (!item || typeof item !== 'object') throw new Error('德州席位无效');
    const p = item as Record<string, unknown>;
    if (!Number.isInteger(p.seat) || !Number.isInteger(p.startingChips) || !Number.isInteger(p.chips)
      || !Number.isInteger(p.bet) || !Number.isInteger(p.committed)
      || typeof p.folded !== 'boolean' || typeof p.allIn !== 'boolean'
      || (p.rank !== null && !Number.isInteger(p.rank))
      || !isCardKeyList(p.cards) || (p.cards.length !== 0 && p.cards.length !== 2)) {
      throw new Error('德州席位字段无效');
    }
    const action = p.action === null || p.action === 'fold' || p.action === 'check' || p.action === 'call'
      || p.action === 'raise' || p.action === 'allin' ? p.action : null;
    return {
      seat: p.seat as number,
      startingChips: p.startingChips as number,
      chips: p.chips as number,
      bet: p.bet as number,
      committed: p.committed as number,
      action,
      folded: p.folded,
      allIn: p.allIn,
      rank: p.rank as number | null,
      cards: [...p.cards],
    };
  });
  let handResult: HoldemReplayHandResult | null = null;
  if (obj.handResult !== null && obj.handResult !== undefined) {
    if (typeof obj.handResult !== 'object') throw new Error('单手结果无效');
    const hr = obj.handResult as Record<string, unknown>;
    if (typeof hr.showdown !== 'boolean' || !Array.isArray(hr.awards)) throw new Error('单手结果字段无效');
    const awards: HoldemReplayAward[] = hr.awards.map((a) => {
      if (!a || typeof a !== 'object') throw new Error('分池结果无效');
      const aw = a as Record<string, unknown>;
      if (!Number.isInteger(aw.amount) || !Array.isArray(aw.winners)) throw new Error('分池字段无效');
      const winners = aw.winners.map((w) => {
        if (!w || typeof w !== 'object') throw new Error('获奖者无效');
        const ww = w as Record<string, unknown>;
        if (!Number.isInteger(ww.seat) || !Number.isInteger(ww.amount)) throw new Error('获奖字段无效');
        return { seat: ww.seat as number, amount: ww.amount as number };
      });
      return {
        amount: aw.amount as number,
        winners,
        hand: typeof aw.hand === 'string' ? aw.hand : null,
      };
    });
    let refund: { seat: number; amount: number } | null = null;
    if (hr.refund !== null && hr.refund !== undefined) {
      const rf = hr.refund as Record<string, unknown>;
      if (!Number.isInteger(rf.seat) || !Number.isInteger(rf.amount)) throw new Error('退筹字段无效');
      refund = { seat: rf.seat as number, amount: rf.amount as number };
    }
    handResult = { showdown: hr.showdown, awards, refund };
  }
  const frame: HoldemReplayFrame = {
    kind: 'holdem',
    seq: expectedSeq,
    phase: obj.phase as HoldemReplayFrame['phase'],
    action: obj.action as HoldemActionKind,
    actorSeat: obj.actorSeat as number | null,
    source: obj.source as ReplaySource,
    nextActors: [...(obj.nextActors as number[])],
    handNumber: obj.handNumber as number,
    street: obj.street,
    level: obj.level as number,
    small: obj.small as number,
    big: obj.big as number,
    button: obj.button as number,
    smallSeat: obj.smallSeat as number,
    bigSeat: obj.bigSeat as number,
    board: [...obj.board],
    pots: [...(obj.pots as number[])],
    actor: obj.actor as number | null,
    players,
    handResult,
  };
  if (obj.params && typeof obj.params === 'object') {
    frame.params = sanitizeHoldemParams(obj.params as Record<string, unknown>);
  }
  if (obj.tournamentResult !== undefined) {
    if (!Array.isArray(obj.tournamentResult)) throw new Error('锦标赛结算无效');
    frame.tournamentResult = sanitizeTournamentResult(obj.tournamentResult as TournamentResult);
  }
  return frame;
}

function sanitizeHoldemParams(raw: Record<string, unknown>): HoldemActionParams {
  const out: HoldemActionParams = {};
  if (Number.isInteger(raw.smallSeat)) out.smallSeat = raw.smallSeat as number;
  if (Number.isInteger(raw.smallPosted)) out.smallPosted = raw.smallPosted as number;
  if (Number.isInteger(raw.bigSeat)) out.bigSeat = raw.bigSeat as number;
  if (Number.isInteger(raw.bigPosted)) out.bigPosted = raw.bigPosted as number;
  if (Number.isInteger(raw.nominalSmall)) out.nominalSmall = raw.nominalSmall as number;
  if (Number.isInteger(raw.nominalBig)) out.nominalBig = raw.nominalBig as number;
  if (typeof raw.requestedAction === 'string') out.requestedAction = raw.requestedAction as HoldemAction;
  if (typeof raw.effectiveAction === 'string') out.effectiveAction = raw.effectiveAction as HoldemAction;
  if (Number.isInteger(raw.payment)) out.payment = raw.payment as number;
  if (Number.isInteger(raw.betAfter)) out.betAfter = raw.betAfter as number;
  if (typeof raw.allIn === 'boolean') out.allIn = raw.allIn;
  if (typeof raw.calledAllIn === 'boolean') out.calledAllIn = raw.calledAllIn;
  if (typeof raw.autoRunout === 'boolean') out.autoRunout = raw.autoRunout;
  if (isCardKeyList(raw.dealtCards)) out.dealtCards = [...raw.dealtCards];
  if (Array.isArray(raw.eliminated)) {
    out.eliminated = raw.eliminated.map((e) => {
      if (!e || typeof e !== 'object') throw new Error('淘汰信息无效');
      const row = e as Record<string, unknown>;
      if (!Number.isInteger(row.seat) || !Number.isInteger(row.rank) || !Number.isInteger(row.scoreChange)) {
        throw new Error('淘汰字段无效');
      }
      return { seat: row.seat as number, rank: row.rank as number, scoreChange: row.scoreChange as number };
    });
  }
  return out;
}

export function sanitizeFrame(raw: unknown, expectedSeq: number, expectedKind?: 'four-player' | 'holdem'): ReplayFrame {
  if (!raw || typeof raw !== 'object') throw new Error('帧数据损坏');
  const obj = raw as Record<string, unknown>;
  if (expectedKind && obj.kind !== expectedKind) throw new Error('帧类型与玩法不匹配');
  if (obj.kind === 'four-player') return sanitizeFourPlayerFrame(obj, expectedSeq);
  if (obj.kind === 'holdem') return sanitizeHoldemFrame(obj, expectedSeq);
  throw new Error('未知帧类型');
}

export function decompressReplayChunk(
  payload: Buffer,
  startSeq: number,
  endSeq: number,
  expectedKind?: 'four-player' | 'holdem',
): ReplayFrame[] {
  const raw = gunzipSync(payload, { maxOutputLength: MAX_CHUNK_DECOMPRESS_BYTES });
  const parsed: unknown = JSON.parse(raw.toString('utf8'));
  if (!Array.isArray(parsed)) throw new Error('分块内容不是数组');
  const expectedCount = endSeq - startSeq + 1;
  if (parsed.length !== expectedCount) throw new Error('分块步数与索引不符');
  return parsed.map((entry, idx) => sanitizeFrame(entry, startSeq + idx, expectedKind));
}

export class ReplayChunkBuilder {
  private chunks: SealedReplayChunk[] = [];
  private openJsons: string[] = [];
  private openStartSeq = 0;
  private openRawBytes = 2; // '[]'
  private nextSeq = 0;
  private totalRawBytes = 0;
  private totalCompressedBytes = 0;
  private aborted = false;
  private abortReason: string | null = null;
  private readonly nodes: ReplayNode[] = [];

  constructor(
    private readonly maxChunkFrames = MAX_CHUNK_FRAMES,
    private readonly maxChunkRawBytes = MAX_CHUNK_RAW_BYTES,
    private readonly maxRawBytes = MAX_REPLAY_RAW_BYTES,
    private readonly maxArchiveBytes = MAX_REPLAY_ARCHIVE_BYTES,
  ) {}

  get isAborted(): boolean {
    return this.aborted;
  }

  get reason(): string | null {
    return this.abortReason;
  }

  get frameCount(): number {
    return this.nextSeq;
  }

  get rawBytes(): number {
    return this.totalRawBytes;
  }

  addNode(node: ReplayNode): void {
    if (this.aborted) return;
    this.nodes.push({ ...node });
  }

  push(frame: ReplayFrame): number {
    if (this.aborted) return -1;
    try {
      const seq = this.nextSeq;
      const stamped: ReplayFrame = { ...frame, seq };
      const json = JSON.stringify(stamped);
      const bytes = Buffer.byteLength(json, 'utf8');
      if (bytes + 2 > this.maxChunkRawBytes) {
        this.abort('single-frame-too-large');
        return -1;
      }
      if (this.totalRawBytes + bytes > this.maxRawBytes) {
        this.abort('raw-limit-exceeded');
        return -1;
      }

      const separatorBytes = this.openJsons.length > 0 ? 1 : 0;
      if (
        this.openJsons.length >= this.maxChunkFrames
        || (this.openJsons.length > 0 && this.openRawBytes + separatorBytes + bytes > this.maxChunkRawBytes)
      ) {
        this.sealCurrentChunk();
        if (this.aborted) return -1;
      }

      if (this.openJsons.length === 0) {
        this.openStartSeq = seq;
        this.openRawBytes = 2 + bytes;
      } else {
        this.openRawBytes += 1 + bytes;
      }
      this.openJsons.push(json);
      this.totalRawBytes += bytes;
      this.nextSeq += 1;
      return seq;
    } catch {
      this.abort('encode-error');
      return -1;
    }
  }

  abort(reason: string): void {
    if (this.aborted) return;
    this.aborted = true;
    this.abortReason = reason;
    this.release();
  }

  release(): void {
    this.chunks = [];
    this.openJsons = [];
    this.nodes.length = 0;
    this.openRawBytes = 2;
  }

  seal(meta: ReplayMeta, members: ReplayArchiveMember[], matchId: number | null): ReplayArchiveInput | null {
    if (this.aborted || this.nextSeq === 0) {
      this.release();
      return null;
    }
    try {
      if (this.openJsons.length > 0) {
        this.sealCurrentChunk();
      }
      if (this.aborted || this.chunks.length === 0) {
        this.release();
        return null;
      }
      const cleanMeta = sanitizeMeta(meta);
      const catalog: ReplayCatalog = {
        totalFrames: this.nextSeq,
        chunks: this.chunks.map(c => ({
          part: c.part,
          startSeq: c.startSeq,
          endSeq: c.endSeq,
          frameCount: c.frameCount,
        })),
        nodes: this.nodes.filter(n => n.seq >= 0 && n.seq < this.nextSeq),
      };
      const cleanCatalog = sanitizeCatalog(catalog);
      const metaJson = JSON.stringify(cleanMeta);
      const catalogJson = JSON.stringify(cleanCatalog);
      const metaBytes = Buffer.byteLength(metaJson, 'utf8');
      const catalogBytes = Buffer.byteLength(catalogJson, 'utf8');
      const totalBytes = metaBytes + catalogBytes + this.totalCompressedBytes;
      if (totalBytes > this.maxArchiveBytes) {
        this.abort('archive-limit-exceeded');
        return null;
      }
      const sealedChunks = this.chunks;
      const rawBytes = this.totalRawBytes;
      this.release();
      return {
        meta: cleanMeta,
        catalog: cleanCatalog,
        chunks: sealedChunks,
        members,
        matchId,
        rawBytes,
        totalBytes,
        metaJson,
        catalogJson,
      };
    } catch {
      this.abort('seal-error');
      return null;
    }
  }

  private sealCurrentChunk(): void {
    if (this.openJsons.length === 0) return;
    const rawStr = '[' + this.openJsons.join(',') + ']';
    const rawBuf = Buffer.from(rawStr, 'utf8');
    const rawBytes = rawBuf.length;
    if (rawBytes > this.maxChunkRawBytes) {
      this.abort('chunk-raw-limit-exceeded');
      return;
    }
    const payload = gzipSync(rawBuf, { level: 1 });
    const compressedBytes = payload.length;
    const part = this.chunks.length;
    const frameCount = this.openJsons.length;
    const startSeq = this.openStartSeq;
    const endSeq = startSeq + frameCount - 1;
    this.totalCompressedBytes += compressedBytes;
    if (this.totalCompressedBytes > this.maxArchiveBytes) {
      this.abort('archive-limit-exceeded');
      return;
    }
    this.chunks.push({
      part,
      startSeq,
      endSeq,
      frameCount,
      rawBytes,
      compressedBytes,
      payload,
    });
    this.openJsons = [];
    this.openRawBytes = 2;
  }
}

export interface FourPlayerHumanSeat {
  owner: string;
  seat: number;
}

export interface FourPlayerRecorderOptions {
  mode: GameMode;
  roomId: string;
  roomKind: RoomKind;
  scored: boolean;
  seats: ReplaySeatInfo[];
  humans: FourPlayerHumanSeat[];
  startedAt?: number;
  getNicknames?: () => string[];
  replayId?: string;
}

interface PendingFourPlayerCall {
  callerSeat: number;
  card: number;
  holderSeat: number;
  selfCall: boolean;
  source: ReplaySource;
}

interface PendingFourPlayerAction {
  kind: 'play' | 'pass';
  seat: number;
  source: ReplaySource;
  cards?: number[];
  playType?: PlayType;
  rank?: number;
  callRevealed?: boolean;
  roundReset?: boolean;
  nextLeadSeat?: number;
}

export class FourPlayerReplayRecorder {
  readonly replayId: string;
  readonly mode: GameMode;
  readonly roomId: string;
  readonly roomKind: RoomKind;
  readonly scored: boolean;
  readonly startedAt: number;
  readonly seats: ReplaySeatInfo[];
  readonly humans: FourPlayerHumanSeat[];

  private readonly builder = new ReplayChunkBuilder();
  private readonly getNicknames: () => string[];
  private readonly openingNames: string[];
  private pendingSource: { source: ReplaySource; seat?: number } | null = null;
  private pendingDealHands: number[][] | null = null;
  private pendingCall: PendingFourPlayerCall | null = null;
  private pendingAction: PendingFourPlayerAction | null = null;
  private prevTribute: ReplayTributeState | null = null;
  private completedTribute: ReplayTributeState | null = null;
  private callInfo: ReplayCallInfo | null = null;
  private lastResult: FourPlayerReplayResult | null = null;
  private finished = false;
  private sealed = false;

  constructor(options: FourPlayerRecorderOptions) {
    this.replayId = options.replayId ?? generateReplayId();
    this.mode = options.mode;
    this.roomId = options.roomId;
    this.roomKind = options.roomKind;
    this.scored = options.scored;
    this.startedAt = options.startedAt ?? Date.now();
    this.seats = options.seats
      .map(s => ({ seat: s.seat, nickname: String(s.nickname), isBot: Boolean(s.isBot), ...(s.score !== undefined ? { score: s.score } : {}) }))
      .sort((a, b) => a.seat - b.seat);
    this.humans = options.humans.map(h => ({ owner: h.owner, seat: h.seat }));
    this.openingNames = [0, 1, 2, 3].map(seat => this.seats.find(s => s.seat === seat)?.nickname ?? `座位${seat + 1}`);
    this.getNicknames = options.getNicknames ?? (() => [...this.openingNames]);
  }

  get isAborted(): boolean {
    return this.builder.isAborted;
  }

  get abortReason(): string | null {
    return this.builder.reason;
  }

  get frameCount(): number {
    return this.builder.frameCount;
  }

  get isFinished(): boolean {
    return this.finished;
  }

  withSource<T>(source: ReplaySource, seat: number | undefined, fn: () => T): T {
    const prev = this.pendingSource;
    this.pendingSource = { source, seat };
    try {
      return fn();
    } finally {
      this.pendingSource = prev;
    }
  }

  abort(reason: string): void {
    this.builder.abort(reason);
  }

  release(): void {
    this.builder.release();
  }

  onEngineEvent(
    engine: {
      getHand(seat: number): Card[];
      getRankings(): number[];
      getTableActions(): Array<TableAction | null>;
      tribute: TributeState | null;
    },
    event: string,
    payload: Record<string, unknown>,
    seat?: number,
  ): void {
    if (this.builder.isAborted || this.finished) return;
    try {
      switch (event) {
        case 'game:start':
          this.pendingDealHands = [0, 1, 2, 3].map(s => encodeCards(engine.getHand(s)));
          return;
        case 'game:deal':
        case 'game:hand':
          return;
        case 'game:tribute':
          this.handleTribute(engine);
          return;
        case 'game:call-request':
          this.handleCallRequest(engine, seat);
          return;
        case 'game:call-result':
          this.handleCallResult(payload);
          return;
        case 'game:team-reveal':
          this.handleTeamReveal(payload);
          return;
        case 'game:play':
          this.handlePlay(payload);
          return;
        case 'game:pass':
          this.handlePass(payload);
          return;
        case 'game:rank':
          if (this.pendingAction?.kind === 'play' && Number.isInteger(payload.rank)) {
            this.pendingAction.rank = payload.rank as number;
          }
          return;
        case 'game:round-reset':
          if (this.pendingAction?.kind === 'pass' && Number.isInteger(payload.seat)) {
            this.pendingAction.roundReset = true;
            this.pendingAction.nextLeadSeat = payload.seat as number;
          }
          return;
        case 'game:turn':
          this.handleTurn(engine, payload);
          return;
        case 'game:over':
          this.handleClosingBeforeOver(engine, payload);
          return;
      }
    } catch {
      this.builder.abort('four-player-capture-error');
    }
  }

  recordOver(payload: Record<string, unknown>): void {
    if (this.builder.isAborted || this.finished) return;
    try {
      const rankings = [...(payload.rankings as number[])];
      const rankedCount = payload.rankedCount as number;
      const scoreChanges = [...(payload.scoreChanges as number[])];
      const remainingHands = (payload.remainingHands as Card[][]).map(encodeCards);
      const lastPlay = encodeTablePlay(payload.lastPlay as TablePlay)!;
      const nextTribute = cloneTributePlan((payload.nextTribute as TributePlan | null) ?? null);
      const finishedAt = typeof payload.finishedAt === 'number' && Number.isFinite(payload.finishedAt)
        ? payload.finishedAt
        : Date.now();
      const rawTotals = Array.isArray(payload.totals)
        ? (payload.totals as { seat: number; nickname: string; score: number }[])
        : this.seats.map(s => ({ seat: s.seat, nickname: this.getNicknames()[s.seat] ?? s.nickname, score: s.score ?? 0 }));
      const totals: ReplayScoreTotal[] = rawTotals.map(t => ({
        seat: t.seat,
        nickname: String(t.nickname),
        score: t.score,
      }));
      const result: FourPlayerReplayResult = {
        rankings,
        rankedCount,
        scoreChanges,
        totals,
        remainingHands,
        lastPlay,
        nextTribute,
        finishedAt,
      };
      this.lastResult = result;
      const names = this.diffNames(totals.reduce<string[]>((acc, t) => {
        acc[t.seat] = t.nickname;
        return acc;
      }, [...this.openingNames]));
      const seq = this.builder.push({
        kind: 'four-player',
        seq: 0,
        phase: 'over',
        action: 'over',
        actorSeat: null,
        source: 'system',
        nextActors: [],
        ...(names ? { names } : {}),
        hands: remainingHands.map(h => [...h]),
        cardCounts: remainingHands.map(h => h.length),
        table: null,
        tableActions: [null, null, null, null],
        rankings: rankings.slice(0, rankedCount),
        isLead: false,
        mustIncludeDiamondFour: false,
        call: this.callInfo ? { ...this.callInfo } : null,
        tribute: this.completedTribute ? this.cloneReplayTribute(this.completedTribute) : null,
        finalPlay: { ...lastPlay, cards: [...lastPlay.cards] },
        result,
      });
      if (seq >= 0) {
        this.builder.addNode({ seq, kind: 'over', label: '本局结算' });
        this.finished = true;
      }
    } catch {
      this.builder.abort('four-player-over-error');
    }
  }

  seal(matchId: number | null): ReplayArchiveInput | null {
    if (this.sealed || !this.finished || this.builder.isAborted || !this.lastResult) {
      this.builder.release();
      return null;
    }
    this.sealed = true;
    const result = this.lastResult;
    const rankedSlice = result.rankings.slice(0, result.rankedCount);
    const members: ReplayArchiveMember[] = this.humans.map(({ owner, seat }) => {
      const rankIdx = rankedSlice.indexOf(seat);
      return {
        owner,
        seat,
        summary: {
          rank: rankIdx >= 0 ? rankIdx + 1 : null,
          scoreChange: result.scoreChanges[seat] ?? 0,
          playerCount: 4,
        },
      };
    });
    const meta: ReplayMeta = {
      schemaVersion: REPLAY_SCHEMA_VERSION,
      replayId: this.replayId,
      mode: this.mode,
      roomId: this.roomId,
      roomKind: this.roomKind,
      scored: this.scored,
      startedAt: this.startedAt,
      finishedAt: result.finishedAt,
      seats: this.seats.map(s => ({ ...s })),
    };
    return this.builder.seal(meta, members, matchId);
  }

  private captureHands(engine: { getHand(seat: number): Card[] }): number[][] {
    return [0, 1, 2, 3].map(s => encodeCards(engine.getHand(s)));
  }

  private diffNames(current = this.getNicknames()): Record<number, string> | undefined {
    let diff: Record<number, string> | undefined;
    for (let seat = 0; seat < 4; seat++) {
      const name = current[seat];
      if (typeof name === 'string' && name !== this.openingNames[seat]) {
        if (!diff) diff = {};
        diff[seat] = name;
      }
    }
    return diff;
  }

  private cloneReplayTribute(state: ReplayTributeState): ReplayTributeState {
    return {
      ...state,
      winners: [...state.winners],
      losers: [...state.losers],
      actors: [...state.actors],
      pickOrder: [...state.pickOrder],
      gifts: state.gifts.map(item => ({ ...item })),
      returns: state.returns.map(item => ({ ...item })),
    };
  }

  private flushPendingDeal(phase: GamePhase, nextActors: number[], isLead: boolean, mustIncludeDiamondFour: boolean): void {
    if (!this.pendingDealHands) return;
    const hands = this.pendingDealHands;
    this.pendingDealHands = null;
    const names = this.diffNames();
    const seq = this.builder.push({
      kind: 'four-player',
      seq: 0,
      phase,
      action: 'deal',
      actorSeat: null,
      source: 'system',
      nextActors: [...nextActors],
      ...(names ? { names } : {}),
      hands: hands.map(h => [...h]),
      cardCounts: hands.map(h => h.length),
      table: null,
      tableActions: [null, null, null, null],
      rankings: [],
      isLead,
      mustIncludeDiamondFour,
      call: null,
      tribute: null,
    });
    if (seq >= 0) {
      this.builder.addNode({ seq, kind: 'start', label: '发牌' });
    }
  }

  private handleTribute(engine: { getHand(seat: number): Card[]; tribute: TributeState | null }): void {
    const next = encodeTributeState(engine.tribute);
    if (!next) return;
    if (this.pendingDealHands) {
      this.flushPendingDeal('tribute', [], false, false);
    }
    const prev = this.prevTribute;
    let action: FourPlayerActionKind = 'tribute-give';
    let actorSeat: number | null = null;
    let source: ReplaySource = 'system';
    const params: FourPlayerActionParams = { toStage: next.stage };

    if (!prev) {
      action = 'tribute-give';
      source = 'system';
    } else if (prev.stage === 'give') {
      action = 'tribute-open';
      source = 'system';
      params.fromStage = 'give';
    } else if (prev.stage === 'take') {
      action = 'tribute-take';
      params.fromStage = 'take';
      const moved = next.gifts.find((item, idx) => prev.gifts[idx]?.to === null && item.to !== null);
      actorSeat = moved?.to ?? this.pendingSource?.seat ?? null;
      source = this.pendingSource?.source ?? 'system';
      if (moved) params.cards = [moved.card];
    } else if (prev.stage === 'return') {
      action = 'tribute-return';
      params.fromStage = 'return';
      const added = next.returns.slice(prev.returns.length);
      actorSeat = added[0]?.from ?? this.pendingSource?.seat ?? null;
      source = this.pendingSource?.source ?? 'system';
      if (added.length) params.cards = added.map(item => item.card);
    } else if (prev.stage === 'pick') {
      action = 'tribute-pick';
      params.fromStage = 'pick';
      const moved = next.returns.find((item, idx) => prev.returns[idx]?.to === null && item.to !== null);
      actorSeat = moved?.to ?? this.pendingSource?.seat ?? null;
      source = this.pendingSource?.source ?? 'system';
      if (moved) params.cards = [moved.card];
    }

    const hands = this.captureHands(engine);
    const nextActors = next.stage === 'give' || next.stage === 'done' ? [] : [...next.actors];
    const names = this.diffNames();
    const seq = this.builder.push({
      kind: 'four-player',
      seq: 0,
      phase: 'tribute',
      action,
      actorSeat,
      source,
      nextActors,
      params,
      ...(names ? { names } : {}),
      hands,
      cardCounts: hands.map(h => h.length),
      table: null,
      tableActions: [null, null, null, null],
      rankings: [],
      isLead: false,
      mustIncludeDiamondFour: false,
      call: null,
      tribute: this.cloneReplayTribute(next),
    });

    if (seq >= 0) {
      if (!prev) {
        this.builder.addNode({ seq, kind: 'tribute', label: '换牌开始' });
      } else if (next.stage === 'done') {
        this.builder.addNode({ seq, kind: 'tribute', label: '换牌完成' });
      }
    }

    this.prevTribute = this.cloneReplayTribute(next);
    if (next.stage === 'done') {
      this.completedTribute = this.cloneReplayTribute(next);
    }
  }

  private handleCallRequest(engine: { getHand(seat: number): Card[] }, seat?: number): void {
    const nextActors = seat !== undefined ? [seat] : [];
    if (this.pendingDealHands) {
      this.flushPendingDeal('calling', nextActors, false, false);
      return;
    }
    const hands = this.captureHands(engine);
    const names = this.diffNames();
    this.builder.push({
      kind: 'four-player',
      seq: 0,
      phase: 'calling',
      action: 'call-request',
      actorSeat: null,
      source: 'system',
      nextActors,
      ...(names ? { names } : {}),
      hands,
      cardCounts: hands.map(h => h.length),
      table: null,
      tableActions: [null, null, null, null],
      rankings: [],
      isLead: false,
      mustIncludeDiamondFour: false,
      call: null,
      tribute: this.completedTribute ? this.cloneReplayTribute(this.completedTribute) : null,
    });
  }

  private handleCallResult(payload: Record<string, unknown>): void {
    const callerSeat = payload.callerSeat as number;
    const card = encodeCard({ r: payload.r as number, s: payload.s as number });
    this.pendingCall = {
      callerSeat,
      card,
      holderSeat: callerSeat,
      selfCall: false,
      source: this.pendingSource?.source ?? 'human',
    };
  }

  private handleTeamReveal(payload: Record<string, unknown>): void {
    if (!this.pendingCall) return;
    this.pendingCall.holderSeat = payload.teammateSeat as number;
    this.pendingCall.selfCall = payload.selfCall === true;
  }

  private handlePlay(payload: Record<string, unknown>): void {
    const seat = payload.seat as number;
    const cards = encodeCards(payload.cards as Card[]);
    const playType = payload.type as PlayType;
    let callRevealed = false;
    if (this.callInfo && !this.callInfo.revealed && cards.includes(this.callInfo.card)) {
      this.callInfo = { ...this.callInfo, revealed: true };
      callRevealed = true;
    }
    this.pendingAction = {
      kind: 'play',
      seat,
      source: this.pendingSource?.source ?? 'human',
      cards,
      playType,
      callRevealed,
    };
  }

  private handlePass(payload: Record<string, unknown>): void {
    const seat = payload.seat as number;
    this.pendingAction = {
      kind: 'pass',
      seat,
      source: this.pendingSource?.source ?? 'human',
    };
  }

  private handleTurn(
    engine: { getHand(seat: number): Card[]; getRankings(): number[] },
    payload: Record<string, unknown>,
  ): void {
    const turnSeat = payload.seat as number;
    const isLead = payload.isLead === true;
    const mustIncludeDiamondFour = payload.mustIncludeDiamondFour === true;

    if (this.pendingDealHands) {
      this.flushPendingDeal('playing', [turnSeat], isLead, mustIncludeDiamondFour);
      return;
    }

    const hands = this.captureHands(engine);
    const table = encodeTablePlay((payload.table as TablePlay | null) ?? null);
    const tableActions = ((payload.tableActions as Array<TableAction | null>) ?? [null, null, null, null])
      .map(encodeTableAction);
    const rankings = engine.getRankings();
    const names = this.diffNames();

    if (this.pendingCall) {
      const pending = this.pendingCall;
      this.pendingCall = null;
      this.callInfo = {
        callerSeat: pending.callerSeat,
        card: pending.card,
        holderSeat: pending.holderSeat,
        selfCall: pending.selfCall,
        revealed: false,
      };
      const seq = this.builder.push({
        kind: 'four-player',
        seq: 0,
        phase: 'playing',
        action: 'call',
        actorSeat: pending.callerSeat,
        source: pending.source,
        nextActors: [turnSeat],
        params: {
          card: pending.card,
          holderSeat: pending.holderSeat,
          selfCall: pending.selfCall,
        },
        ...(names ? { names } : {}),
        hands,
        cardCounts: hands.map(h => h.length),
        table,
        tableActions,
        rankings,
        isLead,
        mustIncludeDiamondFour,
        call: { ...this.callInfo },
        tribute: this.completedTribute ? this.cloneReplayTribute(this.completedTribute) : null,
      });
      if (seq >= 0) {
        this.builder.addNode({
          seq,
          kind: 'call',
          label: pending.selfCall ? '独打叫牌' : '叫牌',
          seat: pending.callerSeat,
        });
      }
      return;
    }

    if (this.pendingAction) {
      const pending = this.pendingAction;
      this.pendingAction = null;
      const params: FourPlayerActionParams = {};
      if (pending.cards) params.cards = [...pending.cards];
      if (pending.playType) params.playType = pending.playType;
      if (pending.rank !== undefined) params.rank = pending.rank;
      if (pending.callRevealed) params.callRevealed = true;
      if (pending.roundReset) params.roundReset = true;
      if (pending.nextLeadSeat !== undefined) params.nextLeadSeat = pending.nextLeadSeat;

      const seq = this.builder.push({
        kind: 'four-player',
        seq: 0,
        phase: 'playing',
        action: pending.kind,
        actorSeat: pending.seat,
        source: pending.source,
        nextActors: [turnSeat],
        ...(Object.keys(params).length ? { params } : {}),
        ...(names ? { names } : {}),
        hands,
        cardCounts: hands.map(h => h.length),
        table,
        tableActions,
        rankings,
        isLead,
        mustIncludeDiamondFour,
        call: this.callInfo ? { ...this.callInfo } : null,
        tribute: this.completedTribute ? this.cloneReplayTribute(this.completedTribute) : null,
      });
      if (seq >= 0) {
        if (pending.callRevealed) {
          this.builder.addNode({ seq, kind: 'call-reveal', label: '叫牌亮出', seat: pending.seat });
        }
        if (pending.rank !== undefined) {
          this.builder.addNode({ seq, kind: 'rank', label: `第${pending.rank}名出完`, seat: pending.seat });
        }
      }
    }
  }

  private handleClosingBeforeOver(
    engine: { getHand(seat: number): Card[]; getRankings(): number[]; getTableActions(): Array<TableAction | null> },
    payload: Record<string, unknown>,
  ): void {
    const pending = this.pendingAction;
    this.pendingAction = null;
    if (!pending || pending.kind !== 'play') return;
    const lastPlay = encodeTablePlay(payload.lastPlay as TablePlay)!;
    const hands = (payload.remainingHands as Card[][]).map(encodeCards);
    const tableActions = engine.getTableActions().map(encodeTableAction);
    const rankings = engine.getRankings();
    const names = this.diffNames();
    const params: FourPlayerActionParams = {
      cards: pending.cards ? [...pending.cards] : [...lastPlay.cards],
      playType: pending.playType ?? lastPlay.type,
      isFinalPlay: true,
    };
    if (pending.rank !== undefined) params.rank = pending.rank;
    if (pending.callRevealed) params.callRevealed = true;

    const seq = this.builder.push({
      kind: 'four-player',
      seq: 0,
      phase: 'playing',
      action: 'play',
      actorSeat: lastPlay.seat,
      source: pending.source,
      nextActors: [],
      params,
      ...(names ? { names } : {}),
      hands,
      cardCounts: hands.map(h => h.length),
      table: { ...lastPlay, cards: [...lastPlay.cards] },
      tableActions,
      rankings,
      isLead: false,
      mustIncludeDiamondFour: false,
      call: this.callInfo ? { ...this.callInfo } : null,
      tribute: this.completedTribute ? this.cloneReplayTribute(this.completedTribute) : null,
      finalPlay: { ...lastPlay, cards: [...lastPlay.cards] },
    });
    if (seq >= 0) {
      if (pending.callRevealed) {
        this.builder.addNode({ seq, kind: 'call-reveal', label: '叫牌亮出', seat: lastPlay.seat });
      }
      if (pending.rank !== undefined) {
        this.builder.addNode({ seq, kind: 'rank', label: `第${pending.rank}名出完`, seat: lastPlay.seat });
      }
      this.builder.addNode({ seq, kind: 'final-play', label: '最后一手', seat: lastPlay.seat });
    }
  }
}

export interface HoldemHumanSeat {
  owner: string;
  seat: number;
}

export interface HoldemRecorderOptions {
  roomId: string;
  roomKind: RoomKind;
  scored: boolean;
  seats: ReplaySeatInfo[];
  humans: HoldemHumanSeat[];
  startedAt?: number;
  replayId?: string;
}

export class HoldemReplayRecorder {
  readonly replayId: string;
  readonly roomId: string;
  readonly roomKind: RoomKind;
  readonly scored: boolean;
  readonly startedAt: number;
  readonly seats: ReplaySeatInfo[];
  readonly humans: HoldemHumanSeat[];

  private readonly builder = new ReplayChunkBuilder();
  private pendingFrame: HoldemReplayFrame | null = null;
  private lastHandFrame: HoldemReplayFrame | null = null;
  private finalResult: TournamentResult | null = null;
  private finishedAt = 0;
  private finished = false;
  private sealed = false;

  constructor(options: HoldemRecorderOptions) {
    this.replayId = options.replayId ?? generateReplayId();
    this.roomId = options.roomId;
    this.roomKind = options.roomKind;
    this.scored = options.scored;
    this.startedAt = options.startedAt ?? Date.now();
    this.seats = options.seats
      .map(s => ({ seat: s.seat, nickname: String(s.nickname), isBot: Boolean(s.isBot) }))
      .sort((a, b) => a.seat - b.seat);
    this.humans = options.humans.map(h => ({ owner: h.owner, seat: h.seat }));
  }

  get isAborted(): boolean {
    return this.builder.isAborted;
  }

  get abortReason(): string | null {
    return this.builder.reason;
  }

  get frameCount(): number {
    return this.builder.frameCount;
  }

  get isFinished(): boolean {
    return this.finished;
  }

  abort(reason: string): void {
    this.pendingFrame = null;
    this.builder.abort(reason);
  }

  release(): void {
    this.pendingFrame = null;
    this.builder.release();
  }

  tournamentObserver(): HoldemTournamentObserver {
    return {
      onDeal: (hand, ctx) => this.handleDeal(hand, ctx),
      onBlinds: (hand, ctx, info) => this.handleBlinds(hand, ctx, info),
      onAction: (hand, ctx, info) => this.handleAction(hand, ctx, info),
      onActorSelected: (_hand, _ctx, actor) => this.handleActorSelected(actor),
      onStreet: (hand, ctx, info) => this.handleStreet(hand, ctx, info),
      onHandResult: (hand, ctx, newlyEliminated) => this.handleHandResult(hand, ctx, newlyEliminated),
    };
  }

  handObserver(handNumber = 1, level = 1, places: readonly Standing[] = []): HoldemHandObserver {
    const ctx: HoldemHandContext = { handNumber, level, places };
    return {
      onDeal: hand => this.handleDeal(hand, ctx),
      onBlinds: (hand, info) => this.handleBlinds(hand, ctx, info),
      onAction: (hand, info) => this.handleAction(hand, ctx, info),
      onActorSelected: (_hand, actor) => this.handleActorSelected(actor),
      onStreet: (hand, info) => this.handleStreet(hand, ctx, info),
      onHandFinished: hand => this.handleHandResult(hand, ctx, []),
    };
  }

  recordTournamentOver(result: TournamentResult, finishedAt: number): void {
    if (this.builder.isAborted || this.finished) return;
    try {
      this.flushPending(null);
      const cleanResult = sanitizeTournamentResult(result);
      const base = this.lastHandFrame;
      const frame: HoldemReplayFrame = {
        kind: 'holdem',
        seq: 0,
        phase: 'over',
        action: 'tournament-over',
        actorSeat: null,
        source: 'system',
        nextActors: [],
        handNumber: base?.handNumber ?? 1,
        street: base?.street ?? 'preflop',
        level: base?.level ?? 1,
        small: base?.small ?? 10,
        big: base?.big ?? 20,
        button: base?.button ?? this.seats[0].seat,
        smallSeat: base?.smallSeat ?? this.seats[0].seat,
        bigSeat: base?.bigSeat ?? this.seats[Math.min(1, this.seats.length - 1)].seat,
        board: base ? [...base.board] : [],
        pots: base ? [...base.pots] : [],
        actor: null,
        players: base
          ? base.players.map(p => ({ ...p, cards: [...p.cards] }))
          : this.seats.map(s => ({
            seat: s.seat,
            startingChips: 0,
            chips: 0,
            bet: 0,
            committed: 0,
            action: null,
            folded: false,
            allIn: false,
            rank: cleanResult.find(r => r.seat === s.seat)?.rank ?? null,
            cards: [],
          })),
        handResult: base?.handResult
          ? {
            showdown: base.handResult.showdown,
            awards: base.handResult.awards.map(a => ({
              amount: a.amount,
              hand: a.hand,
              winners: a.winners.map(w => ({ ...w })),
            })),
            refund: base.handResult.refund ? { ...base.handResult.refund } : null,
          }
          : null,
        tournamentResult: cleanResult,
      };
      const seq = this.builder.push(frame);
      if (seq >= 0) {
        this.builder.addNode({
          seq,
          kind: 'tournament-over',
          label: '锦标赛结算',
          handNumber: frame.handNumber,
          street: frame.street,
        });
        this.finalResult = cleanResult;
        this.finishedAt = finishedAt;
        this.finished = true;
      }
    } catch {
      this.abort('holdem-over-error');
    }
  }

  seal(matchId: number | null): ReplayArchiveInput | null {
    if (this.sealed || !this.finished || this.builder.isAborted || !this.finalResult) {
      this.release();
      return null;
    }
    this.sealed = true;
    const result = this.finalResult;
    const members: ReplayArchiveMember[] = this.humans.map(({ owner, seat }) => {
      const row = result.find(r => r.seat === seat);
      return {
        owner,
        seat,
        summary: {
          rank: row?.rank ?? null,
          ...(row?.humanRank !== undefined ? { humanRank: row.humanRank } : {}),
          scoreChange: row?.scoreChange ?? 0,
          playerCount: this.seats.length,
        },
      };
    });
    const meta: ReplayMeta = {
      schemaVersion: REPLAY_SCHEMA_VERSION,
      replayId: this.replayId,
      mode: 'holdem',
      roomId: this.roomId,
      roomKind: this.roomKind,
      scored: this.scored,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      seats: this.seats.map(s => ({ ...s })),
    };
    return this.builder.seal(meta, members, matchId);
  }

  private snapshotPlayers(hand: HoldemHand, places: readonly Standing[]): HoldemReplayPlayer[] {
    return this.seats.map(({ seat }) => {
      const p = hand.players.find(item => item.seat === seat);
      const rank = places.find(item => item.seat === seat)?.rank ?? null;
      if (!p) {
        return {
          seat,
          startingChips: 0,
          chips: 0,
          bet: 0,
          committed: 0,
          action: null,
          folded: false,
          allIn: false,
          rank,
          cards: [],
        };
      }
      return {
        seat,
        startingChips: p.startingChips,
        chips: p.chips,
        bet: p.bet,
        committed: p.committed,
        action: p.action,
        folded: p.folded,
        allIn: p.startingChips > 0 && p.committed === p.startingChips,
        rank,
        cards: encodeCards(p.cards),
      };
    });
  }

  private buildBaseFrame(
    hand: HoldemHand,
    ctx: HoldemHandContext,
    overrides: Pick<HoldemReplayFrame, 'phase' | 'action' | 'actorSeat' | 'source' | 'nextActors' | 'actor' | 'handResult'> & {
      params?: HoldemActionParams;
    },
  ): HoldemReplayFrame {
    return {
      kind: 'holdem',
      seq: 0,
      phase: overrides.phase,
      action: overrides.action,
      actorSeat: overrides.actorSeat,
      source: overrides.source,
      nextActors: [...overrides.nextActors],
      ...(overrides.params ? { params: overrides.params } : {}),
      handNumber: ctx.handNumber,
      street: hand.street,
      level: ctx.level,
      small: hand.bigBlind / 2,
      big: hand.bigBlind,
      button: hand.button,
      smallSeat: hand.smallSeat,
      bigSeat: hand.bigSeat,
      board: encodeCards(hand.board),
      pots: [...hand.potAmounts],
      actor: overrides.actor,
      players: this.snapshotPlayers(hand, ctx.places),
      handResult: overrides.handResult,
    };
  }

  private flushPending(actor: number | null): void {
    if (!this.pendingFrame) return;
    const frame = this.pendingFrame;
    this.pendingFrame = null;
    frame.actor = actor;
    frame.nextActors = actor !== null ? [actor] : [];
    const seq = this.builder.push(frame);
    if (seq >= 0 && frame.params?.allIn && frame.action !== 'blinds') {
      this.builder.addNode({
        seq,
        kind: 'allin',
        label: frame.params.calledAllIn ? '跟注全下' : '全下',
        handNumber: frame.handNumber,
        street: frame.street,
        seat: frame.actorSeat ?? undefined,
      });
    }
  }

  private handleDeal(hand: HoldemHand, ctx: HoldemHandContext): void {
    if (this.builder.isAborted || this.finished) return;
    try {
      this.flushPending(null);
      const frame = this.buildBaseFrame(hand, ctx, {
        phase: 'preflop',
        action: 'deal',
        actorSeat: null,
        source: 'system',
        nextActors: [],
        actor: null,
        handResult: null,
      });
      frame.pots = [];
      const seq = this.builder.push(frame);
      if (seq >= 0) {
        this.builder.addNode({
          seq,
          kind: 'hand-start',
          label: `第 ${ctx.handNumber} 手`,
          handNumber: ctx.handNumber,
          street: 'preflop',
        });
      }
    } catch {
      this.abort('holdem-deal-error');
    }
  }

  private handleBlinds(hand: HoldemHand, ctx: HoldemHandContext, info: HoldemBlindsInfo): void {
    if (this.builder.isAborted || this.finished) return;
    try {
      this.flushPending(null);
      this.pendingFrame = this.buildBaseFrame(hand, ctx, {
        phase: 'preflop',
        action: 'blinds',
        actorSeat: null,
        source: 'system',
        nextActors: [],
        actor: null,
        handResult: null,
        params: {
          smallSeat: info.smallSeat,
          smallPosted: info.smallPosted,
          bigSeat: info.bigSeat,
          bigPosted: info.bigPosted,
          nominalSmall: info.nominalSmall,
          nominalBig: info.nominalBig,
        },
      });
    } catch {
      this.abort('holdem-blinds-error');
    }
  }

  private handleAction(hand: HoldemHand, ctx: HoldemHandContext, info: HoldemActionInfo): void {
    if (this.builder.isAborted || this.finished) return;
    try {
      this.flushPending(null);
      this.pendingFrame = this.buildBaseFrame(hand, ctx, {
        phase: hand.street,
        action: info.action,
        actorSeat: info.seat,
        source: info.source,
        nextActors: [],
        actor: null,
        handResult: null,
        params: {
          requestedAction: info.action,
          effectiveAction: info.effectiveAction,
          payment: info.payment,
          betAfter: info.betAfter,
          allIn: info.allIn,
          calledAllIn: info.calledAllIn,
        },
      });
    } catch {
      this.abort('holdem-action-error');
    }
  }

  private handleActorSelected(actor: number | null): void {
    if (this.builder.isAborted || this.finished) return;
    try {
      this.flushPending(actor);
    } catch {
      this.abort('holdem-actor-error');
    }
  }

  private handleStreet(hand: HoldemHand, ctx: HoldemHandContext, info: HoldemStreetInfo): void {
    if (this.builder.isAborted || this.finished) return;
    try {
      this.flushPending(null);
      const actor = info.autoRunout ? null : hand.actor;
      const frame = this.buildBaseFrame(hand, ctx, {
        phase: info.street,
        action: 'street',
        actorSeat: null,
        source: 'system',
        nextActors: actor !== null ? [actor] : [],
        actor,
        handResult: null,
        params: {
          autoRunout: info.autoRunout,
          dealtCards: encodeCards(info.dealtCards),
        },
      });
      const seq = this.builder.push(frame);
      if (seq >= 0) {
        this.builder.addNode({
          seq,
          kind: info.street as ReplayNodeKind,
          label: info.street === 'flop' ? '翻牌' : info.street === 'turn' ? '转牌' : '河牌',
          handNumber: ctx.handNumber,
          street: info.street,
        });
      }
    } catch {
      this.abort('holdem-street-error');
    }
  }

  private handleHandResult(hand: HoldemHand, ctx: HoldemHandContext, newlyEliminated: Standing[]): void {
    if (this.builder.isAborted || this.finished || !hand.result) return;
    try {
      this.flushPending(null);
      const handResult: HoldemReplayHandResult = {
        showdown: hand.result.showdown,
        awards: hand.result.awards.map(a => ({
          amount: a.amount,
          hand: a.hand,
          winners: a.winners.map(w => ({ seat: w.seat, amount: w.amount })),
        })),
        refund: hand.result.refund ? { seat: hand.result.refund.seat, amount: hand.result.refund.amount } : null,
      };
      const params: HoldemActionParams | undefined = newlyEliminated.length
        ? {
          eliminated: newlyEliminated.map(e => ({
            seat: e.seat,
            rank: e.rank,
            scoreChange: e.scoreChange,
          })),
        }
        : undefined;
      const frame = this.buildBaseFrame(hand, ctx, {
        phase: 'hand-over',
        action: 'hand-result',
        actorSeat: null,
        source: 'system',
        nextActors: [],
        actor: null,
        handResult,
        params,
      });
      const seq = this.builder.push(frame);
      if (seq >= 0) {
        this.lastHandFrame = { ...frame, seq };
        this.builder.addNode({
          seq,
          kind: 'hand-result',
          label: handResult.awards.length > 1
            ? `分池结算（${handResult.awards.length}池）`
            : handResult.showdown ? '摊牌结算' : '弃牌收池',
          handNumber: ctx.handNumber,
          street: hand.street,
        });
        if (newlyEliminated.length > 0) {
          this.builder.addNode({
            seq,
            kind: 'elimination',
            label: newlyEliminated.length > 1
              ? `并列淘汰 ${newlyEliminated.length} 人`
              : `淘汰 #${newlyEliminated[0].rank}`,
            handNumber: ctx.handNumber,
            street: hand.street,
            seat: newlyEliminated[0].seat,
          });
        }
      }
    } catch {
      this.abort('holdem-result-error');
    }
  }
}


