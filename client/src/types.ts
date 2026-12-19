import type { RoomMode } from '../../server/game';
import type { ChatMessage } from '../../server/chat';
import type { EmoteEvent, Interaction } from '../../server/room';
import type { TributePlan, TributeState } from '../../server/tribute';
export type {
  FourPlayerActionKind,
  FourPlayerActionParams,
  FourPlayerReplayFrame,
  FourPlayerReplayResult,
  HoldemActionKind,
  HoldemActionParams,
  HoldemReplayAward,
  HoldemReplayFrame,
  HoldemReplayHandResult,
  HoldemReplayPlayer,
  HoldemStreet,
  ReplayCallInfo,
  ReplayCatalog,
  ReplayChunkIndex,
  ReplayChunkPayload,
  ReplayDetailPayload,
  ReplayFrame,
  ReplayListItem,
  ReplayMeta,
  ReplayNode,
  ReplayNodeKind,
  ReplaySeatInfo,
  ReplaySource,
  ReplayStatusPayload,
  ReplayTableAction,
  ReplayTablePlay,
  ReplayTransfer,
  ReplayTributeState,
} from '../../server/replay';

export type GameMode = RoomMode;

export interface Card {
  r: number;
  s: number;
}

export interface PublicPlayer {
  seat: number;
  nickname: string;
  ready: boolean;
  connected: boolean;
  score: number;
  isBot?: boolean;
}

export interface RoomState {
  roomId: string;
  mode: GameMode;
  kind: 'normal' | 'test';
  testing?: boolean;
  hostSeat: number;
  spectatorCount?: number;
  phase: 'waiting' | 'tribute' | 'calling' | 'playing' | 'over';
  players: PublicPlayer[];
}

export interface TablePlay {
  seat: number;
  cards: Card[];
  type: string;
}

export interface TableAction {
  seat: number;
  kind: 'play' | 'pass';
  cards: Card[];
  type: string | null;
}

export interface ScoreTotal {
  seat: number;
  nickname: string;
  score: number;
}

export interface GameOver {
  finishedAt?: number;
  lastPlay: TablePlay;
  nextTribute: TributePlan | null;
  remainingHands: Card[][];
  rankedCount: number;
  rankings: number[];
  scoreChanges?: number[];
  totals?: ScoreTotal[];
  yourSeat?: number;
  yourScoreChange?: number;
  yourTotal?: number;
}

export type { LeaderboardPlayer, PlayerStats } from '../../server/db';

export interface RematchState {
  votes: number[];
  count: number;
  total: number;
  expiresAt: number | null;
}

export interface MatchHistoryPlayer {
  seat: number;
  nickname: string;
  rank: number | null;
  scoreChange: number;
}

export interface MatchHistory {
  id: number;
  roomId: string;
  mode: GameMode;
  playerCount?: number;
  createdAt: string;
  rank: number | null;
  scoreChange: number;
  rankings: number[];
  scoreChanges: number[];
  players: MatchHistoryPlayer[];
}

export interface Turn {
  seat: number;
  table: TablePlay | null;
  tableActions: (TableAction | null)[];
  cardCounts: number[];
  isLead: boolean;
  mustIncludeDiamondFour: boolean;
  rankings?: number[];
}

export interface Team {
  callerSeat: number;
  teammateSeat: number;
  selfCall: boolean;
}

export interface GameState {
  hand: Card[];
  tribute: TributeState | null;
  turn: Turn | null;
  canRespond: boolean | null;
  calling: boolean;
  call: (Card & { callerSeat: number }) | null;
  team: Team | null;
  deadline: number | null;
  rankings: number[];
  result: GameOver | null;
  rematch: RematchState | null;
}

export type Panel = 'leaderboard' | 'records' | 'rules' | 'review' | 'leave' | 'settings';

export type LiveGameEventInput =
  | { kind: 'interaction'; interaction: Interaction }
  | { kind: 'emote'; emote: EmoteEvent }
  | { kind: 'chat'; message: ChatMessage }
  | { kind: 'deal' }
  | { kind: 'play'; play: TablePlay }
  | { kind: 'pass'; seat: number }
  | { kind: 'round-reset'; seat: number }
  | { kind: 'call-request' }
  | { kind: 'call-result'; call: Card & { callerSeat: number } }
  | { kind: 'team-reveal'; team: Team }
  | { kind: 'my-turn'; canRespond: boolean }
  | { kind: 'tribute'; state: NonNullable<GameState['tribute']>; fresh: boolean }
  | { kind: 'game-over'; result: GameOver }
  | { kind: 'holdem-over'; isChampion: boolean; won: boolean };

export type LiveGameEvent = LiveGameEventInput & { seq: number };
