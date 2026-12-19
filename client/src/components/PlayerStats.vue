<script setup lang="ts">
import { computed } from 'vue';
import { ChevronRight, PlayCircle } from '@lucide/vue';
import { modeNames, signed } from '../cards';
import type { MatchHistory, PlayerStats, ReplayListItem } from '../types';

const props = defineProps<{
  stats: PlayerStats;
  personal: boolean;
  matches?: MatchHistory[];
  matchesLoaded?: boolean;
  replays?: ReplayListItem[];
  replaysLoading?: boolean;
  replaysFailed?: boolean;
  replaysUnavailable?: boolean;
}>();
defineEmits<{ details: []; openReplay: [replayId: string]; retryReplays: [] }>();
const date = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});
const replayByMatchId = computed(() => {
  const map = new Map<number, ReplayListItem>();
  for (const item of props.replays ?? []) {
    if (item.matchId !== null) map.set(item.matchId, item);
  }
  return map;
});
const recentMatches = computed(() => (props.matches ?? []).slice(0, 10));
</script>

<template>
  <article class="profile">
    <div class="summary">
      <h3 class="truncate">{{ stats.nickname }}</h3>
      <div><strong>{{ signed(stats.score) }}</strong>总积分</div>
      <div><strong>{{ stats.games }}</strong>总局数</div>
      <div><strong>{{ stats.firsts }}</strong>第一名</div>
      <div><strong>{{ Number((stats.winRate * 100).toFixed(1)) }}%</strong>胜率</div>
    </div>
    <small>胜率按第一名次数占总局数的比例计算</small>
    <h3>各玩法战绩</h3>
    <ul>
      <li v-for="(item, mode) in stats.modes" :key="mode">
        <strong>{{ modeNames[mode] }}</strong><span>{{ item.games }} 局</span>
        <b :class="{ positive: item.score > 0 }">{{ signed(item.score) }} 分</b>
      </li>
    </ul>
    <div class="recent">
      <h3>最近 10 局</h3>
      <button v-if="personal && stats.games" @click="$emit('details')">对局明细<ChevronRight :size="15" /></button>
    </div>
    <ol v-if="personal && matchesLoaded && recentMatches.length">
      <li v-for="match in recentMatches" :key="match.id">
        <div>
          <strong>{{ modeNames[match.mode] }}{{ match.playerCount ? ' · ' + match.playerCount + ' 人' : '' }}</strong>
          <time :datetime="match.createdAt">{{ date.format(new Date(match.createdAt)) }}</time>
        </div>
        <span>{{ match.rank ? '第 ' + match.rank + ' 名' : '未出完' }}</span>
        <b :class="{ positive: match.scoreChange > 0 }">{{ signed(match.scoreChange) }}</b>
        <button
          v-if="replayByMatchId.has(match.id)"
          type="button"
          class="mini-replay"
          @click="$emit('openReplay', replayByMatchId.get(match.id)!.replayId)"
        >
          <PlayCircle :size="14" />回放
        </button>
        <span v-else class="replay-tag">{{ replaysLoading ? '…' : '无回放' }}</span>
      </li>
    </ol>
    <ol v-else-if="stats.recent.length">
      <li v-for="(record, i) in stats.recent" :key="i">
        <div>
          <strong>{{ modeNames[record.mode] }}</strong>
          <time :datetime="record.createdAt">{{ date.format(new Date(record.createdAt)) }}</time>
        </div>
        <span>{{ record.rank ? '第 ' + record.rank + ' 名' : '未出完' }}</span>
        <b :class="{ positive: record.scoreChange > 0 }">{{ signed(record.scoreChange) }}</b>
      </li>
    </ol>
    <p v-else>暂无正式对局记录</p>

    <template v-if="personal">
      <div class="recent replay-section-head">
        <h3>最近 20 局回放</h3>
        <button v-if="replaysFailed" type="button" @click="$emit('retryReplays')">重试</button>
      </div>
      <p v-if="replaysLoading && !(replays?.length)" class="replay-hint">正在加载回放列表…</p>
      <p v-else-if="replaysFailed" class="replay-hint">回放列表加载失败，可点击重试</p>
      <p v-else-if="replaysUnavailable || !(replays?.length)" class="replay-hint">暂无可观看回放</p>
      <ol v-else class="replay-list">
        <li v-for="item in replays" :key="item.replayId">
          <div class="replay-meta">
            <div class="replay-title">
              <strong>{{ modeNames[item.mode] }}{{ item.mode === 'holdem' ? ' · ' + item.playerCount + ' 人' : '' }}</strong>
              <em v-if="item.roomKind === 'test'" class="badge test">测试</em>
              <em v-if="!item.scored" class="badge unscored">不计分</em>
            </div>
            <time :datetime="new Date(item.finishedAt).toISOString()">
              {{ date.format(new Date(item.finishedAt)) }} · {{ item.frameCount }} 步
            </time>
          </div>
          <span class="replay-rank">
            {{ item.rank ? '第 ' + item.rank + ' 名' : '未出完' }}
            <template v-if="item.humanRank"> · 真人第 {{ item.humanRank }}</template>
          </span>
          <b :class="{ positive: item.scored && item.scoreChange > 0 }">{{ item.scored ? signed(item.scoreChange) : '—' }}</b>
          <button type="button" class="mini-replay" @click="$emit('openReplay', item.replayId)">
            <PlayCircle :size="14" />回放
          </button>
        </li>
      </ol>
    </template>
  </article>
</template>

<style scoped>
.summary {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px 0;
  padding: 16px 4px;
  border-radius: 14px;
  color: #fff7e4;
  background: linear-gradient(115deg, #155948, #05382e);
  text-align: center;
  font-size: 12px;
}
.summary h3 { grid-column: 1 / -1; font-size: 18px; color: #f8d897; }
.summary strong { display: block; font-size: clamp(16px, 4vw, 21px); font-variant-numeric: tabular-nums; }
.summary div + div { border-left: 1px solid #ecd59955; }
small, time { display: block; font-size: 12px; color: var(--muted); }
small { text-align: center; margin-block: 7px 18px; }
h3 { font-size: 16px; }
.recent, li { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.recent { margin-block: 12px 4px; min-height: 40px; }
button { color: #12604b; min-height: 40px; font-size: 14px; font-weight: 650; }
li { font-size: 14px; padding: 8px 2px; border-bottom: 1px solid #e5d4b5; }
li > :first-child { margin-right: auto; min-width: 0; }
li b { min-width: 3.4em; text-align: right; flex: none; }
li span { color: #635a45; flex: none; }
li .positive { color: var(--red); }
.mini-replay {
  flex: none;
  min-height: 30px;
  padding: 0 9px;
  border-radius: 15px;
  border: 1px solid #16604e77;
  background: #e6f2e8;
  color: #115443;
  font-size: 12px;
  gap: 4px;
}
.replay-tag {
  flex: none;
  font-size: 12px;
  color: var(--muted);
  min-width: 3.6em;
  text-align: center;
}
.replay-section-head { margin-top: 18px; }
.replay-hint { font-size: 13px; color: var(--muted); padding: 6px 2px; }
.replay-title { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.badge {
  font-style: normal;
  font-size: 11px;
  font-weight: 650;
  padding: 1px 6px;
  border-radius: 99px;
}
.badge.test { background: #f2dfc2; color: #7f4b18; }
.badge.unscored { background: #e5e8df; color: #4e5b4e; }
.replay-rank { font-size: 13px; }
</style>
