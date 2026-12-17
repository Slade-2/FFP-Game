import type { EmoteKind } from '../../server/room';
import type { SfxCue } from './experience';

export interface EmoteSpec {
  kind: EmoteKind;
  label: string;
  headline: string;
  caption: string;
  durationMs: number;
  sfx: SfxCue;
}

export const EMOTE_SPECS: Record<EmoteKind, EmoteSpec> = {
  tea: {
    kind: 'tea',
    label: '喝茶',
    headline: '慢品好茶',
    caption: '端起盖碗 · 慢品好茶',
    durationMs: 2500,
    sfx: 'emoteTea',
  },
  fortune: {
    kind: 'fortune',
    label: '招财',
    headline: '招财进宝',
    caption: '摇响金铃 · 招财进宝',
    durationMs: 2600,
    sfx: 'emoteFortune',
  },
  hurry: {
    kind: 'hurry',
    label: '催牌',
    headline: '快出牌',
    caption: '拍响惊堂木 · 快出牌',
    durationMs: 2350,
    sfx: 'emoteHurry',
  },
  admire: {
    kind: 'admire',
    label: '妙啊',
    headline: '妙 啊',
    caption: '展扇赞叹 · 妙啊',
    durationMs: 2450,
    sfx: 'emoteAdmire',
  },
  cheer: {
    kind: 'cheer',
    label: '满堂彩',
    headline: '满堂彩',
    caption: '鸣炮贺彩 · 满堂彩',
    durationMs: 2600,
    sfx: 'emoteCheer',
  },
  chill: {
    kind: 'chill',
    label: '茶凉了',
    headline: '茶凉了',
    caption: '茶盏打翻 · 茶凉了',
    durationMs: 2500,
    sfx: 'emoteChill',
  },
};

export const EMOTE_LIST: readonly EmoteSpec[] = Object.values(EMOTE_SPECS);

export function getEmoteSpec(kind: EmoteKind): EmoteSpec {
  return EMOTE_SPECS[kind];
}
