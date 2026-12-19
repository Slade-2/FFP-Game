<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';
import { ArrowLeft, ChevronRight, History, PlayCircle, RefreshCw, Trophy, X } from '@lucide/vue';
import { modeNames, playNames, signed } from '../cards';
import TransferList from './TransferList.vue';
import SettingsPanel from './SettingsPanel.vue';
import PlayerStats from './PlayerStats.vue';
import type {
  GameMode, GameState, LeaderboardPlayer, MatchHistory, Panel, ReplayListItem, ScoreTotal, PlayerStats as Stats,
} from '../types';

const props = defineProps<{
  panel: Panel;
  mode?: GameMode;
  token: string;
  players: ScoreTotal[];
  seat: number | null;
  tribute: GameState['tribute'];
  replayRefreshKey?: number;
}>();
const emit = defineEmits<{ close: []; leave: []; panel: [name: Panel]; openReplay: [replayId: string] }>();
const titles: Record<Panel, string> = {
  rules: '玩法说明', review: '本局换牌记录', records: '我的战绩', leaderboard: '积分榜', leave: '离开牌局？', settings: '设置',
};
const dialog = ref<HTMLDialogElement>();
const leaders = shallowRef<LeaderboardPlayer[]>([]);
const profile = ref('');
const stats = shallowRef<Stats>();
const details = ref(false);
const matches = shallowRef<MatchHistory[]>([]);
const matchesLoaded = ref(false);
const selected = shallowRef<MatchHistory>();
const replays = shallowRef<ReplayListItem[]>([]);
const loading = ref(false);
const failed = ref(false);
const matchesLoading = ref(false);
const matchesFailed = ref(false);
const replaysLoading = ref(false);
const replaysFailed = ref(false);
const replaysUnavailable = ref(false);
const date = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});
let primaryController: AbortController | undefined;
let matchesController: AbortController | undefined;
let replaysController: AbortController | undefined;

const replayByMatchId = computed(() => {
  const map = new Map<number, ReplayListItem>();
  for (const item of replays.value) {
    if (item.matchId !== null) map.set(item.matchId, item);
  }
  return map;
});

async function loadPrimary() {
  const mine = props.panel === 'records';
  if (mine && !props.token) return;
  const path = mine ? '/api/stats'
    : profile.value ? '/api/stats/' + profile.value : '/api/leaderboard?profiles=1';
  primaryController?.abort();
  const active = primaryController = new AbortController();
  loading.value = true;
  failed.value = false;
  const timeout = window.setTimeout(() => active.abort(), 8000);
  try {
    const response = await fetch(path, {
      headers: mine ? { Authorization: 'Bearer ' + props.token } : {},
      signal: active.signal,
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw Error();
    if (active !== primaryController) return;
    if (data.stats) stats.value = data.stats;
    else leaders.value = data.players;
  } catch {
    if (active === primaryController) failed.value = true;
  } finally {
    window.clearTimeout(timeout);
    if (active === primaryController) loading.value = false;
  }
}

async function loadMatches() {
  if (props.panel !== 'records' || !props.token) return;
  matchesController?.abort();
  const active = matchesController = new AbortController();
  matchesLoading.value = true;
  matchesFailed.value = false;
  const timeout = window.setTimeout(() => active.abort(), 8000);
  try {
    const response = await fetch('/api/matches', {
      headers: { Authorization: 'Bearer ' + props.token },
      signal: active.signal,
    });
    const data = await response.json();
    if (!response.ok || !data.ok || !Array.isArray(data.matches)) throw Error();
    if (active !== matchesController) return;
    matches.value = data.matches;
    matchesLoaded.value = true;
  } catch {
    if (active === matchesController) matchesFailed.value = true;
  } finally {
    window.clearTimeout(timeout);
    if (active === matchesController) matchesLoading.value = false;
  }
}

async function loadReplays() {
  if (props.panel !== 'records' || !props.token) return;
  replaysController?.abort();
  const active = replaysController = new AbortController();
  replaysLoading.value = true;
  replaysFailed.value = false;
  replaysUnavailable.value = false;
  const timeout = window.setTimeout(() => active.abort(), 8000);
  try {
    const response = await fetch('/api/replays', {
      headers: { Authorization: 'Bearer ' + props.token },
      signal: active.signal,
    });
    if (active !== replaysController) return;
    if (response.status === 404) {
      replays.value = [];
      replaysUnavailable.value = true;
      return;
    }
    const data = await response.json();
    if (!response.ok || !data.ok || !Array.isArray(data.items)) throw Error();
    if (active !== replaysController) return;
    replays.value = data.items;
  } catch {
    if (active === replaysController) replaysFailed.value = true;
  } finally {
    window.clearTimeout(timeout);
    if (active === replaysController) replaysLoading.value = false;
  }
}

function loadRecords() {
  void loadPrimary();
  void loadMatches();
  void loadReplays();
}

function openDetails() {
  details.value = true;
  if (!matchesLoaded.value && !matchesLoading.value) void loadMatches();
}

watch([profile, details, selected], () => {
  if (dialog.value) dialog.value.scrollTop = 0;
});

watch(() => props.replayRefreshKey, () => {
  if (props.panel === 'records' && props.token) void loadReplays();
});

onMounted(() => {
  dialog.value?.showModal();
  if (props.panel === 'records') loadRecords();
  else if (props.panel === 'leaderboard') void loadPrimary();
});
onUnmounted(() => {
  primaryController?.abort();
  matchesController?.abort();
  replaysController?.abort();
});
watch(() => props.panel, panel => {
  const target = panel === 'rules' ? '.rules-back' : '.rules-link';
  if (dialog.value) dialog.value.scrollTop = 0;
  dialog.value?.querySelector<HTMLButtonElement>(target)?.focus();
}, { flush: 'post' });
</script>

<template>
  <dialog ref="dialog" :class="{ 'review-dialog': panel === 'review' }" aria-labelledby="panel-title" @cancel.prevent="emit('close')" @click.self="emit('close')">
    <section class="paper modal">
      <header>
        <button v-if="panel === 'rules'" class="rules-back" aria-label="返回设置" @click="emit('panel', 'settings')"><ArrowLeft :size="20" /></button>
        <button v-if="profile" aria-label="返回积分榜" :disabled="loading" @click="profile = ''; failed = false"><ArrowLeft :size="20" /></button>
        <button v-if="details" aria-label="返回我的战绩" :disabled="loading" @click="details = false; selected = undefined; failed = false"><ArrowLeft :size="20" /></button>
        <h2 id="panel-title">{{ profile ? '玩家战绩' : details ? '对局明细' : titles[panel] }}</h2>
        <button v-if="panel === 'leaderboard' && !profile" aria-label="刷新积分榜" :disabled="loading" @click="loadPrimary"><RefreshCw :size="18" /></button>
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
      <SettingsPanel v-if="panel === 'settings'" :token="token" :in-room="seat !== null" @rules="emit('panel', 'rules')" />
      <div v-else-if="panel === 'leave'" class="confirm">
        <p v-if="seat !== null && seat < 0">结束观战并返回大厅，牌局将继续。</p>
        <p v-else-if="mode === 'holdem'">离开后仍保留座位并照常下盲。超时能过则过，否则弃牌。凭原房号可重新入座，比赛照常计分。</p>
        <p v-else>离开后将由系统托管，本局仍按原规则结算。</p>
        <div><button class="secondary" @click="emit('close')">继续游戏</button>
          <button class="primary" @click="emit('leave')">确认离开</button></div>
      </div>
      <article v-else-if="panel === 'rules'" class="instructions">
        <details v-if="!mode || mode === 'holdem'" :open="mode === 'holdem'" class="holdem-rules">
          <summary>德州扑克 · 锦标赛</summary>
          <p>2–6 人，房主可在赛前增减机器人。开赛时锁定在线席位，每人 1500 筹码。无前注、重购和增购。开赛后不能补位，剩一人时夺冠。</p>
          <h3>发牌与下注</h3>
          <p>每人两张底牌，先下注，依次发三张翻牌、一张转牌、一张河牌，每次发牌后再下注。庄家 D 顺时针轮换，左侧两位依次下小盲和大盲。单挑时庄家下小盲。翻牌前从大盲左侧开始，以后从庄家左侧开始。</p>
          <p>可弃牌、过牌、跟注、加注或全下。加注到的金额包含本轮已下的筹码，增量至少为上次完整加注的增量，首次至少一个大盲。短全下不会让已行动的玩家重新获得加注权。预选跟注只对当前金额有效。</p>
          <p>每次限时 30 秒，超时能过则过，否则弃牌。掉线仍要下盲，可用原浏览器回来继续。无人需要决定时自动发完，弃牌只剩一家时直接收池，不亮底牌。</p>
          <h3>牌型与分池</h3>
          <p>从七张中取最大的五张。由大到小为同花顺、四条、葫芦、同花、顺子、三条、两对、一对、高牌。A 可作最大牌，也可组成最小的 A–2–3–4–5。依次比关键点数和踢脚，花色不分大小。</p>
          <p>全下只能赢取自己投入范围内的池。主池与各边池独立结算，无人跟注的多余筹码退回。平手均分，余筹从庄家左侧起顺时针分给赢家。</p>
          <h3>升盲与积分</h3>
          <p>机器人参加比赛但不计分，结算按真人之间的名次计分。只有一名真人时为练习局，不计入总分和战绩。</p>
          <p>每 5 分钟升一级，下一手生效。小盲/大盲依次为 10/20、15/30、25/50、50/100、75/150、100/200、150/300、200/400、300/600、400/800、600/1200、800/1600、1000/2000、1500/3000、2000/4000，此后从 3000/6000、4000/8000 起每两级翻倍。</p>
          <p>手牌结算后筹码归零即淘汰，越晚淘汰名次越高。同手比较手初筹码，多者在前，相同则并列。N 人赛第 i 名得 (N + 1 − 2i) × 2 分，六人依次为 +10、+6、+2、−2、−6、−10。并列平分所占名次的积分，总和为零。测试房不记分。</p>
        </details>
        <section v-if="mode !== 'holdem'">
        <h3>四人一副牌</h3>
        <p>去掉大小王，每人 13 张。持有 ♦4 的人先出，首手须带 ♦4。逆时针轮流出牌，跟牌时可以不出。其他人都不出，最后出牌的人重新领出，已出完则轮到下一家。</p>
        <p>轻点选牌，也可以按住手牌左右滑动连选，回滑缩小范围。从已选牌开始滑动可取消选择。一次最多选 5 张。</p>
        <p>叫牌、出牌、还贡和每次选牌各有 30 秒。要不起时 5 秒后自动过牌。</p>
        <h3>怎么管牌</h3>
        <p>点数从大到小为 3、2、A、K、Q、J、10 至 4。花色从大到小为 ♠、♥、♣、♦。</p>
        <p>单张须同花色点数更大，或同点数花色更大。对子先比点数，再比最大花色。三张和四张各自只比点数。跟牌张数须相同。</p>
        <p>五张从大到小为同花顺、{{ playNames.FOUR_WITH_ONE }}、{{ playNames.FULL_HOUSE }}、{{ playNames.FLUSH }}、顺子。</p>
        <p>炸弹是四张同点牌加一张单牌，葫芦是三张同点牌加一对，都比主牌点数。清一色是五张同一花色的牌。清一色、顺子和同花顺先比最大牌的点数，再比花色。顺子只能从 4 到 A，不能带 2 或 3。</p>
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
        </section>
      </article>
      <div v-else-if="(details ? matchesLoading && !matchesLoaded : loading) || (details ? matchesFailed && !matchesLoaded : failed)" class="empty" role="status">
        {{ (details ? matchesFailed : failed) ? '加载失败' : '正在加载…' }}
        <button v-if="details ? matchesFailed : failed" class="secondary" @click="details ? loadMatches() : loadPrimary()">重试</button>
      </div>
      <PlayerStats
        v-else-if="stats && (profile || (panel === 'records' && !details))"
        :stats="stats"
        :personal="!profile"
        :matches="!profile ? matches : undefined"
        :matches-loaded="!profile ? matchesLoaded : undefined"
        :replays="!profile ? replays : undefined"
        :replays-loading="!profile ? replaysLoading : undefined"
        :replays-failed="!profile ? replaysFailed : undefined"
        :replays-unavailable="!profile ? replaysUnavailable : undefined"
        @details="openDetails"
        @open-replay="emit('openReplay', $event)"
        @retry-replays="loadReplays"
      />
      <template v-else-if="panel === 'leaderboard'">
        <ol v-if="leaders.length" class="standings">
          <li v-for="(player, i) in leaders" :key="player.publicId">
            <button class="profile-link" @click="profile = player.publicId; loadPrimary()">
              <b>{{ i + 1 }}</b><strong class="truncate">{{ player.nickname }}</strong>
              <span>{{ signed(player.score) }}</span><ChevronRight :size="16" />
            </button>
          </li>
        </ol>
        <p v-else class="empty"><Trophy /> 暂无积分排名</p>
      </template>
      <template v-else-if="selected">
        <div class="detail-bar">
          <button class="detail-back" @click="selected = undefined"><ArrowLeft :size="16" />返回列表</button>
          <button
            v-if="replayByMatchId.has(selected.id)"
            type="button"
            class="detail-replay-btn"
            @click="emit('openReplay', replayByMatchId.get(selected.id)!.replayId)"
          >
            <PlayCircle :size="15" />回放本局
          </button>
          <span v-else class="detail-replay-none">{{ replaysLoading ? '加载中…' : '无回放' }}</span>
        </div>
        <p>{{ modeNames[selected.mode] }}{{ selected.playerCount ? ' · ' + selected.playerCount + ' 人' : '' }} · 房间 {{ selected.roomId }} · {{ date.format(new Date(selected.createdAt)) }}</p>
        <ol class="standings">
          <li v-for="player in selected.players" :key="player.seat">
            <b :class="{ unfinished: !player.rank }">{{ player.rank ?? '未出完' }}</b><strong class="truncate">{{ player.nickname }}</strong>
            <span>{{ signed(player.scoreChange) }}</span>
          </li>
        </ol>
      </template>
      <div v-else-if="matches.length" class="matches">
        <button v-for="match in matches" :key="match.id" @click="selected = match">
          <strong>{{ modeNames[match.mode] }}{{ match.playerCount ? ' · ' + match.playerCount + ' 人' : '' }}</strong>
          <small>{{ date.format(new Date(match.createdAt)) }}</small>
          <span>{{ match.rank ? '第' + match.rank + '名' : '未出完' }}</span>
          <b>{{ signed(match.scoreChange) }}</b>
          <em class="match-replay-chip" :class="{ has: replayByMatchId.has(match.id) }">
            {{ replayByMatchId.has(match.id) ? '回放' : '无回放' }}
          </em>
          <ChevronRight :size="16" />
        </button>
      </div>
      <p v-else-if="panel === 'records'" class="empty"><History />暂无对局记录<small>与好友完成正式牌局后可在这里查看</small></p>
    </section>
  </dialog>
</template>

<style scoped>
.standings li:has(.profile-link) { padding-block: 0; }
.profile-link { width: 100%; min-height: 48px; gap: 10px; }
.profile-link svg { color: var(--muted); }
.detail-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.detail-replay-btn {
  min-height: 34px;
  padding: 0 12px;
  border-radius: 17px;
  border: 1px solid #16604e77;
  background: #e6f2e8;
  color: #115443;
  font-size: 13px;
  font-weight: 650;
}
.detail-replay-none {
  font-size: 13px;
  color: var(--muted);
}
.match-replay-chip {
  font-style: normal;
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 99px;
  background: #ece4d0;
  color: var(--muted);
  flex: none;
}
.match-replay-chip.has {
  background: #e1f1e6;
  color: #115443;
  font-weight: 650;
}
</style>
