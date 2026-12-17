<script setup lang="ts">
import { ChevronRight } from '@lucide/vue';
import { modeNames, signed } from '../cards';
import type { PlayerStats } from '../types';

defineProps<{ stats: PlayerStats; personal: boolean }>();
defineEmits<{ details: [] }>();
const date = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});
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
    <ol v-if="stats.recent.length">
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
li > :first-child { margin-right: auto; }
li b { min-width: 4.5em; text-align: right; }
li span { color: #635a45; }
li .positive { color: var(--red); }
</style>
