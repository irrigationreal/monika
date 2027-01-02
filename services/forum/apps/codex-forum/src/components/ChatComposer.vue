<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';

import { useForumState } from '../composables/useForumState';
import { compileContexts } from '../lib/chatContext';

import type { ChatContextOption } from '@irrigationreal/codex-forum-contracts';

import type { Thinking, useTemporaryChat } from '../composables/useTemporaryChat';

const props = defineProps<{
  draft: ReturnType<typeof useTemporaryChat>['draft']['value'];
  contexts: ChatContextOption[];
  owner: string;
  fixed: string;
  active: boolean;
  busy: string;
  compact: boolean;
}>();
const emit = defineEmits<{ send: [options: { forumId: string; model: string; reasoning: Thinking }]; stop: [] }>();
const state = useForumState();
const area = ref<HTMLTextAreaElement>();
const settings = ref<HTMLDialogElement>();
const prefs = 'chat-prefs:' + props.owner;
const model = ref(''),
  thinking = ref<Thinking>(),
  enter = ref(true);
const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const;
try {
  const data = JSON.parse(localStorage.getItem(prefs) ?? '{}');
  if (typeof data.model === 'string') model.value = data.model;
  if (levels.includes(data.thinking)) thinking.value = data.thinking;
  enter.value = data.enter !== false;
} catch {
  /* optional preferences */
}
watch([model, thinking, enter], () => {
  try {
    localStorage.setItem(prefs, JSON.stringify({ model: model.value, thinking: thinking.value, enter: enter.value }));
  } catch {
    /* storage disabled */
  }
});
const choice = computed(() => state.modelCatalog.value?.items.find((m) => m.id === model.value));
const classify = computed(() => compileContexts(props.contexts));
const result = ref(classify.value(''));
const checking = ref(false);
const review = ref(false);
const context = computed(() => props.fixed || props.draft.manual || result.value.id);
const forum = computed(() => props.contexts.find((f) => f.id === context.value));
function score() {
  result.value = classify.value(props.draft.text);
  checking.value = false;
}
watch(
  [classify, () => props.draft.manual, () => props.draft.text],
  (_, prev, cleanup) => {
    review.value = false;
    if (props.fixed || props.draft.manual) {
      checking.value = false;
      return;
    }
    if (!props.draft.text || prev?.[0] !== classify.value || prev?.[1]) {
      score();
      return;
    }
    checking.value = true;
    const timer = window.setTimeout(score, 220);
    cleanup(() => window.clearTimeout(timer));
  },
  { immediate: true, flush: 'sync' }
);
const status = computed(() => {
  if (props.fixed) return 'Context fixed · ' + (forum.value?.name ?? 'unavailable');
  if (props.draft.manual) return 'Selected manually';
  if (checking.value) return 'Checking context…';
  const r = result.value;
  if (r.winner) return 'Suggested ' + r.winner.name + ' · matched “' + r.winner.hits.slice(0, 2).join('”, “') + '”';
  return (
    (r.ambiguous ? 'Multiple matches' : props.draft.text ? 'No specific match' : 'Automatic context') +
    ' · ' +
    (forum.value ? 'default: ' + forum.value.name : 'choose a forum')
  );
});
function submit() {
  if (props.draft.locked) return;
  const seen = context.value;
  if (!props.fixed && !props.draft.manual) score();
  if (seen !== context.value) {
    review.value = true;
    return;
  }
  if (!forum.value || !props.draft.text.trim()) return;
  review.value = false;
  emit('send', {
    forumId: context.value,
    model: props.active ? '' : (choice.value?.id ?? ''),
    reasoning: props.active ? undefined : thinking.value,
  });
}
function key(e: KeyboardEvent) {
  if (e.isComposing || e.shiftKey || e.altKey) return;
  if (e.ctrlKey || e.metaKey || (enter.value && matchMedia('(pointer:fine)').matches)) {
    e.preventDefault();
    if (!e.repeat) submit();
  }
}
function file(f?: File) {
  if (props.draft.locked || (f && f === props.draft.file)) return;
  props.draft.file = f;
  props.draft.upload = '';
}
function paste(e: ClipboardEvent) {
  const f = e.clipboardData?.files[0];
  if (f) {
    e.preventDefault();
    file(f);
  }
}
watch(
  () => props.busy,
  async (b, old) => {
    if (!b && old && matchMedia('(pointer:fine)').matches) {
      await nextTick();
      area.value?.focus();
    }
  }
);
</script>
<template>
  <form
    class="chat-compose"
    @submit.prevent="submit"
    @dragover.prevent
    @drop.prevent="$event.dataTransfer?.files[0] && file($event.dataTransfer.files[0])"
  >
    <div v-if="draft.review" role="alert">
      Delivery uncertain. Check the conversation before resending.
      <button
        type="button"
        @click="
          draft.text = '';
          file();
          draft.review = false;
        "
      >
        Discard draft
      </button>
    </div>
    <div v-if="draft.file" class="chat-row">
      {{ draft.file.name }} · private upload · expires in one week
      <button type="button" :disabled="draft.locked" @click="file()">Remove</button>
    </div>
    <textarea
      ref="area"
      v-model="draft.text"
      :disabled="draft.locked"
      maxlength="60000"
      :rows="compact ? 2 : 3"
      placeholder="What's on your mind?"
      aria-label="Message Monika"
      @keydown.enter="key"
      @paste="paste"
    />
    <div class="chat-row controls">
      <input
        hidden
        ref="picker"
        type="file"
        @change="
          if (($event.target as HTMLInputElement).files?.length) file(($event.target as HTMLInputElement).files?.[0]);
          ($event.target as HTMLInputElement).value = '';
        "
      />
      <button
        type="button"
        aria-label="Attach file"
        title="Attach one file"
        :disabled="draft.locked"
        @click="($refs['picker'] as HTMLInputElement).click()"
      >
        ＋
      </button>
      <button type="button" class="model" aria-label="Model and chat settings" @click="settings?.showModal()">
        {{ choice?.label || choice?.id || 'Model' }} ▾
      </button>
      <select
        v-if="!fixed"
        aria-label="Working context"
        :disabled="draft.locked"
        :value="context"
        @change="draft.manual = ($event.target as HTMLSelectElement).value"
      >
        <option value="" disabled>Choose context</option>
        <option v-for="f of contexts" :key="f.id" :value="f.id">{{ f.name }}</option>
      </select>
      <button v-if="active" type="button" :disabled="draft.locked" @click="emit('stop')">Stop</button>
      <button class="primary" :disabled="draft.locked || !draft.text.trim() || (!forum && !checking)">
        {{ active ? 'Steer' : 'Send' }}
      </button>
    </div>
    <div class="chat-row chat-meta">
      <span role="status" aria-live="polite"
        >{{ busy || status }} {{ review ? '· Context changed. Review and send again.' : '' }}</span
      >
      <button v-if="draft.manual && !fixed" type="button" :disabled="draft.locked" @click="draft.manual = ''">
        Use automatic
      </button>
      <span class="retention"
        ><template v-if="!compact && !fixed">Not posted until you create a thread · </template>Temporary history ·
        Memory stays on</span
      >
    </div>
    <dialog ref="settings" aria-label="Chat settings" closedby="any">
      <h3>Chat settings</h3>
      <label
        >Model<select v-model="model" :disabled="active">
          <option value="">Session model</option>
          <option v-for="m in state.modelCatalog.value?.items" :key="m.id" :value="m.id">{{ m.label || m.id }}</option>
        </select></label
      >
      <label
        >Thinking level<select v-model="thinking" :disabled="active">
          <option :value="undefined">Session thinking</option>
          <option v-for="level in levels" :key="level">{{ level }}</option>
        </select></label
      >
      <label><input type="checkbox" v-model="enter" /> Enter sends on desktop (Shift+Enter adds a line)</label>
      <p>Preferences apply to future messages on this device. Ctrl/⌘+Enter always sends.</p>
      <p>
        Context selects the workspace and eventual thread destination, not an immediate post. History expires, but
        memories, external actions and backups can outlive it. Private uploads expire separately after one week.
      </p>
      <button type="button" class="primary" @click="settings?.close()">Done</button>
    </dialog>
  </form>
</template>
