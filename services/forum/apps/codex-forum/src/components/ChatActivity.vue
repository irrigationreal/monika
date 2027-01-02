<script setup lang="ts">
import { computed, ref } from 'vue';

import TopicTraceViewer from './TopicTraceViewer.vue';

import type { TemporaryChatResponse, ToolRunDto } from '@irrigationreal/codex-forum-contracts';

const props = defineProps<{ snapshot: TemporaryChatResponse; busy: string; admin: boolean; follow: boolean }>();
const emit = defineEmits<{ latest: []; stop: [] }>();
const dialog = ref<HTMLDialogElement>();
const phase = computed(() =>
  props.busy === 'Stopping…'
    ? 'stopping'
    : (props.snapshot.activity ?? (props.snapshot.chat?.active ? 'responding' : 'idle'))
);
const status = computed(
  () =>
    ({
      idle: '',
      responding: 'Monika is working…',
      background: 'Background work in progress',
      compacting: 'Compacting context…',
      stopping: 'Stopping…',
      uncertain: 'Stop not confirmed. Check background work.',
      stopped: 'Stopped',
      failed: 'Response failed',
    })[phase.value]
);
const spinning = computed(() => ['responding', 'compacting', 'stopping'].includes(phase.value));
const trace = computed(() => (props.admin ? (props.snapshot.trace ?? []) : []));
const tools = computed<ToolRunDto[]>(() =>
  trace.value.map((row) => ({
    id: row.id,
    tool: row.tool,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt ?? null,
    exitCode: row.exitCode ?? null,
    redactionsApplied: true,
    visibility: 'internal',
  }))
);
const live = computed(() =>
  phase.value === 'responding' ? tools.value.filter((_, i) => trace.value[i]?.group === props.snapshot.traceGroup) : []
);
</script>
<template>
  <div
    v-if="status || tools.length || snapshot.memoryEdits || !follow || snapshot.contextPercent != null"
    class="chat-activity"
  >
    <div class="chat-row">
      <span v-if="status" role="status"
        ><span v-if="spinning" class="vb-spinner vb-spinner-dark" aria-hidden="true"></span> {{ status }}</span
      >
      <button v-if="phase === 'uncertain' || phase === 'background'" :disabled="!!busy" @click="emit('stop')">
        {{ phase === 'uncertain' ? 'Retry stop' : 'Stop work' }}
      </button>
      <span v-if="snapshot.memoryEdits">Memory updates: {{ snapshot.memoryEdits }}</span>
      <span v-if="snapshot.contextPercent != null" title="Estimated context use · Automatic compaction enabled"
        >Context {{ Math.round(snapshot.contextPercent) }}%</span
      >
      <button v-if="tools.length" @click="dialog?.showModal()">Trace · {{ tools.length }} recent</button>
      <button v-if="!follow" @click="emit('latest')">Latest ↓</button>
    </div>
    <TopicTraceViewer v-if="live.length" class="chat-trace-preview" :chat-tools="live" preview />
    <dialog v-if="tools.length" ref="dialog" aria-label="Chat trace" class="chat-trace-dialog" closedby="any">
      <div class="chat-row">
        <strong>Trace · last {{ tools.length }} calls</strong><button @click="dialog?.close()">Close</button>
      </div>
      <TopicTraceViewer :chat-tools="tools" />
    </dialog>
  </div>
</template>
<style scoped>
.chat-activity {
  max-height: 30%;
}
.chat-row {
  justify-content: space-between;
}
.chat-activity [role='status'] {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.talk dialog.chat-trace-dialog {
  width: min(94vw, 62rem);
}
@media (max-width: 760px), (max-height: 540px) {
  .chat-trace-preview {
    display: none;
  }
  .chat-activity {
    max-height: 22%;
  }
}
</style>
