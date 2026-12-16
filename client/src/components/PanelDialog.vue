<script setup lang="ts">
import { onMounted, onUnmounted, ref, shallowRef } from 'vue';
import { ArrowLeft, ChevronRight, History, RefreshCw, Trophy, X } from '@lucide/vue';
import { modeNames, signed } from '../cards';
import TransferList from './TransferList.vue';
import type { GameState, LeaderboardPlayer, MatchHistory, Panel, ScoreTotal } from '../types';

const props = defineProps<{
  panel: Panel;
  token: string;
  players: ScoreTotal[];
  seat: number | null;
  tribute: GameState['tribute'];
}>();
const emit = defineEmits<{ close: []; leave: [] }>();
const titles = { rules: '玩法说明', review: '本局换牌记录', records: '对局记录', leaderboard: '积分榜', leave: '离开牌局？' };
const dialog = ref<HTMLDialogElement>();
const leaders = shallowRef<LeaderboardPlayer[]>([]);
const matches = shallowRef<MatchHistory[]>([]);
const selected = shallowRef<MatchHistory>();
const loading = ref(false);
const failed = ref(false);
const date = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});
let controller: AbortController | undefined;

async function load() {
  const history = props.panel === 'records';
  if (history && !props.token) return;
  controller = new AbortController();
  loading.value = true;
  failed.value = false;
  const timeout = window.setTimeout(() => controller?.abort(), 8000);
  try {
    const response = await fetch(history ? '/api/matches' : '/api/leaderboard', {
      headers: history ? { Authorization: 'Bearer ' + props.token } : {},
      signal: controller.signal,
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw Error();
    if (history) matches.value = data.matches;
    else leaders.value = data.players;
  } catch {
    failed.value = true;
  } finally {
    window.clearTimeout(timeout);
    loading.value = false;
  }
}

onMounted(() => {
  dialog.value?.showModal();
  if (props.panel === 'records' || props.panel === 'leaderboard') void load();
});
onUnmounted(() => controller?.abort());
</script>

<template>
  <dialog ref="dialog" :class="{ 'review-dialog': panel === 'review' }" aria-labelledby="panel-title" @cancel.prevent="emit('close')" @click.self="emit('close')">
    <section class="paper modal">
      <header>
        <h2 id="panel-title">{{ titles[panel] }}</h2>
        <button v-if="panel === 'leaderboard'" aria-label="刷新积分榜" :disabled="loading" @click="load"><RefreshCw :size="18" /></button>
        <button aria-label="关闭" @click="emit('close')"><X :size="22" /></button>
      </header>
      <component
        :is="panel === 'rules' ? 'details' : 'article'"
        v-if="(panel === 'review' || panel === 'rules') && tribute && seat !== null" class="review"
      >
        <summary v-if="panel === 'rules'">本局换牌记录</summary>
        <section>
          <h3>贡牌</h3>
          <TransferList :transfers="tribute.gifts" :players="players" :seat="seat" />
        </section>
        <section>
          <h3>还贡</h3>
          <TransferList :transfers="tribute.returns" :players="players" :seat="seat" />
        </section>
      </component>
      <div v-if="panel === 'leave'" class="confirm">
        <p>离开后将由系统托管，本局仍按原规则结算。</p>
        <div><button class="secondary" @click="emit('close')">继续游戏</button>
          <button class="primary" @click="emit('leave')">确认离开</button></div>
      </div>
      <article v-else-if="panel === 'rules'" class="instructions">
        <h3>四人一副牌</h3>
        <p>去掉大小王，每人 13 张。持有 ♦4 的人先出，首手须带 ♦4。逆时针轮流出牌，跟牌时可以不出。其他人都不出，最后出牌的人重新领出，已出完则轮到下一家。</p>
        <p>轻点选牌，也可以按住手牌左右滑动连选，回滑缩小范围。从已选牌开始滑动可取消选择。一次最多选 5 张。</p>
        <p>叫牌、出牌、还贡和每次选牌各有 30 秒。要不起时 5 秒后自动过牌。</p>
        <h3>怎么管牌</h3>
        <p>点数从大到小为 3、2、A、K、Q、J、10 至 4。花色从大到小为 ♠、♥、♣、♦。</p>
        <p>单张须同花色点数更大，或同点数花色更大。对子先比点数，再比最大花色。三张和四张各自只比点数。跟牌张数须相同。</p>
        <p>五张从大到小为同花顺、四带一、三带二、同花、顺子。四带一和三带二比主牌点数，其余比最大牌的点数再比花色。顺子只能从 4 到 A，不能带 2 或 3。</p>
        <h3>打花 · 个人战</h3>
        <p>按出完顺序，依次得 +4、+2、−2、−4 分。</p>
        <h3>打朋友 · 暗队友</h3>
        <p>首家先叫一张 4 至 10 的牌，不能叫 ♦4。持牌人是暗队友。叫牌打出后公开身份。队友名次为 1、2 时各得 4 分，1、3 各得 2 分，1、4 或 2、3 得 0 分，另外一队得相反分数。同队包揽前两名立即结束，另两人不分名次。</p>
        <p>叫到自己的牌即独打。自己第一个出完得 12 分，否则扣 12 分，对方三人平分相反分数。</p>
        <h3>积分-打朋友</h3>
        <p>按上面的名次和独打规则计分。下一局重新发牌，直接叫牌。</p>
        <h3>贡牌-打朋友</h3>
        <p>计分相同。原桌再来一局时，先换牌，再由持 ♦4 的人重新叫牌组队。首局和头包尾（第一、第四同队）免贡。</p>
        <p>双贡（第一、第二同队）时，两位输家各贡最大的 2 张。四张从大到小排列，第一名拿第 1、3 张，第二名拿第 2、4 张。单贡（第一、第三同队）时，各贡最大的一张，第一名拿大的，第三名拿小的。</p>
        <p>独打赢，另三人各贡最大的 2 张。独打输，独打者贡最大的 6 张，由第一名、另两位赢家按剩牌从少到多轮选两轮。同张数从第一名的下家起按出牌顺序排。</p>
        <p>收几张就自选还几张，可还刚收到的牌，不能还 ♦4。按每位贡牌者的最大贡牌从大到小轮选还贡牌，每轮每人一张。只有一位贡牌者时直接收齐。</p>
        <p>测试房和有机器人的牌局不计入总分与战绩。</p>
      </article>
      <div v-else-if="loading || failed" class="empty" role="status">
        {{ failed ? '加载失败' : '正在加载…' }}
        <button v-if="failed" class="secondary" @click="load">重试</button>
      </div>
      <template v-else-if="panel === 'leaderboard'">
        <ol v-if="leaders.length" class="standings">
          <li v-for="(player, i) in leaders" :key="i">
            <b>{{ i + 1 }}</b><strong class="truncate">{{ player.nickname }}</strong>
            <span>{{ signed(player.score) }}</span>
          </li>
        </ol>
        <p v-else class="empty"><Trophy /> 暂无积分排名</p>
      </template>
      <template v-else-if="selected">
        <button class="detail-back" @click="selected = undefined"><ArrowLeft :size="16" />返回列表</button>
        <p>{{ modeNames[selected.mode] }} · 房间 {{ selected.roomId }} · {{ date.format(new Date(selected.createdAt)) }}</p>
        <ol class="standings">
          <li v-for="player in selected.players" :key="player.seat">
            <b :class="{ unfinished: !player.rank }">{{ player.rank ?? '未出完' }}</b><strong class="truncate">{{ player.nickname }}</strong>
            <span>{{ signed(player.scoreChange) }}</span>
          </li>
        </ol>
      </template>
      <div v-else-if="matches.length" class="matches">
        <button v-for="match in matches" :key="match.id" @click="selected = match">
          <strong>{{ modeNames[match.mode] }}</strong>
          <small>{{ date.format(new Date(match.createdAt)) }}</small>
          <span>{{ match.rank ? '第' + match.rank + '名' : '未出完' }}</span> <b>{{ signed(match.scoreChange) }}</b><ChevronRight :size="16" />
        </button>
      </div>
      <p v-else-if="panel === 'records'" class="empty"><History />暂无对局记录<small>与三位好友完成正式牌局后可在这里查看</small></p>
    </section>
  </dialog>
</template>
