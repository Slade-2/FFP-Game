import type { RoomMode } from '../../server/game';
import type { TributePlan, TributeState } from '../../server/tribute';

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

export interface LeaderboardPlayer {
  nickname: string;
  score: number;
}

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

export type Panel = 'leaderboard' | 'records' | 'rules' | 'review' | 'leave';
