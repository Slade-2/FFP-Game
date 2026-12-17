<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { Download, Hourglass, RefreshCw, Share2, X } from '@lucide/vue';
import avatarUrl from '../art/players.webp';
import { modeNames } from '../cards';
import { renderReport, reportKey, type Report } from '../report';

const props = defineProps<{ report: Report }>();
const dialog = ref<HTMLDialogElement>();
const generating = ref(false);
const failed = ref(false);
const source = ref('');
const file = shallowRef<File>();
const shareable = ref(false);
let mounted = true;
let version = 0;

watch(() => reportKey(props.report), () => {
  version++;
  generating.value = false;
  failed.value = false;
  source.value = '';
  file.value = undefined;
  shareable.value = false;
  dialog.value?.close();
});

onBeforeUnmount(() => { mounted = false; });

async function open() {
  if (generating.value) return;
  const current = version;
  const report = props.report;
  generating.value = true;
  failed.value = false;
  try {
    if (!source.value) {
      const avatars = new Image();
      avatars.src = avatarUrl;
      await Promise.all([
        avatars.decode(),
        document.fonts?.ready
          ? Promise.race([document.fonts.ready, new Promise(resolve => setTimeout(resolve, 300))])
          : Promise.resolve(),
      ]);
      if (!mounted || current !== version) return;
      const blob = await renderReport(report, avatars);
      if (!mounted || current !== version) return;
      // 原生 img 可长按，图片留在本机。编码与读取异步执行，生成期间不占对局操作锁。
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
      if (!mounted || current !== version) return;
      source.value = dataUrl;
      // 部分内置浏览器有 File 但不支持文件分享，不能因此丢掉长按保存和下载入口。
      try {
        file.value = new File([blob], modeNames[report.mode] + '-战报.png', { type: 'image/png' });
        shareable.value = !!navigator.canShare?.({ files: [file.value] });
      } catch {
        shareable.value = false;
      }
    }
    await nextTick();
    if (mounted && current === version && !document.querySelector('dialog[open]')) dialog.value?.showModal();
  } catch {
    if (mounted && current === version) failed.value = true;
  } finally {
    if (current === version) generating.value = false;
  }
}

async function share() {
  if (!file.value) return;
  try {
    await navigator.share({ files: [file.value] });
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) shareable.value = false;
  }
}
</script>

<template>
  <button class="report-button" :disabled="generating" :aria-busy="generating"
    aria-label="分享战报" title="分享战报" @click="open">
    <Hourglass v-if="generating" :size="17" />
    <RefreshCw v-else-if="failed" :size="17" />
    <Share2 v-else :size="17" /><span>{{ generating ? '生成中' : failed ? '重试' : '战报' }}</span>
  </button>
  <Teleport to="body">
    <dialog ref="dialog" class="report-dialog" aria-label="战报图片" @click.self="dialog?.close()">
      <div>
        <button class="close-report" aria-label="关闭战报" @click="dialog?.close()"><X :size="20" /></button>
        <img v-if="source" :src="source" alt="牌局战报，长按图片可保存" />
        <p>长按图片保存到相册，微信内也可长按保存</p>
        <div class="report-actions">
          <a class="secondary" :href="source" :download="file?.name ?? '战报.png'"><Download :size="17" />下载图片</a>
          <button v-if="shareable" class="primary" @click="share"><Share2 :size="17" />保存或分享</button>
        </div>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.report-button { flex: none; gap: 4px; min-height: 34px; padding-inline: 9px; border-radius: 18px; color: #17614c; border: 1px solid #a4bda7; font-size: 13px; font-weight: 650; }
.report-dialog { text-align: center; width: min(92vw, 415px); border-radius: 14px; }
.report-dialog > div { padding: 10px 10px 16px; color: var(--ink); background: #fff6de; }
.close-report { position: absolute; right: 16px; top: 16px; width: 36px; height: 36px; color: #fff6de; background: #062e29dd; border: 1px solid #f6d18b; border-radius: 50%; }
.report-dialog img { display: block; width: 100%; height: auto; max-height: 72dvh; object-fit: contain; user-select: auto; -webkit-user-select: auto; -webkit-touch-callout: default; }
.report-dialog p { margin: 9px auto; font-size: 13px; }
.report-actions { display: flex; justify-content: center; gap: 10px; }
.report-actions > * { display: inline-flex; align-items: center; justify-content: center; gap: 5px; text-decoration: none; font-size: 14px; min-height: 40px; padding-inline: 12px; flex: 1; }
@media (max-width: 480px) {
  .report-button { padding-inline: 6px; font-size: 12px; gap: 3px; }
}
@media (max-width: 374px), (max-height: 640px) and (orientation: landscape) {
  .report-button span { display: none; }
  .report-button { border: none; padding: 0; width: 30px; }
}
@media (max-height: 480px) and (orientation: landscape) {
  .report-dialog { width: min(88vw, 560px); }
  .report-dialog > div { display: grid; grid-template-columns: 56% 1fr; align-items: end; gap: 8px; padding: 6px; }
  .report-dialog img { max-height: 84dvh; grid-row: 1 / 3; }
  .report-dialog p { margin: 4px 14px; line-height: 1.65; }
  .report-actions { flex-direction: column; padding: 0 14px; align-self: start; }
}
</style>
