<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';

import { useForumState } from '../composables/useForumState';
import { compileContexts } from '../lib/chatContext';

import type { ChatContextOption, TemporaryChatResponse } from '@irrigationreal/codex-forum-contracts';

import type { Thinking, useTemporaryChat } from '../composables/useTemporaryChat';

const props = defineProps<{
  draft: ReturnType<typeof useTemporaryChat>['draft']['value'];
  contexts: ChatContextOption[];
  owner: string;
  fixed: string;
  session?: TemporaryChatResponse | undefined;
  active: boolean;
  blocked?: boolean;
  busy: string;
  compact: boolean;
}>();
const emit = defineEmits<{ send: [options: { forumId: string; model: string; reasoning: Thinking }]; stop: [] }>();
const state = useForumState();
const area = ref<HTMLTextAreaElement>();
const settings = ref<HTMLDialogElement>();
const prefs = 'chat-prefs:' + props.owner;
const enter = ref(true);
const rememberedModel = ref('');
const rememberedThinking = ref<Thinking>();
const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const;
try {
  const data = JSON.parse(localStorage.getItem(prefs) ?? '{}');
  // Old preferences saved every edit. Don't turn them into opt-in defaults.
  if (typeof data.rememberedModel === 'string') rememberedModel.value = data.rememberedModel;
  if (levels.includes(data.rememberedThinking)) rememberedThinking.value = data.rememberedThinking;
  enter.value = data.enter !== false;
} catch {
  /* optional preferences */
}
watch([rememberedModel, rememberedThinking, enter], () => {
  try {
    localStorage.setItem(
      prefs,
      JSON.stringify({
        rememberedModel: rememberedModel.value,
        rememberedThinking: rememberedThinking.value,
        enter: enter.value,
      })
    );
  } catch {
    /* storage disabled */
  }
});
const models = computed(() => state.modelCatalog.value?.items ?? []);
const hasModel = (id: string) => models.value.some((item) => item.id === id);
const existing = computed(() => !!props.fixed);
const sessionModel = computed(() => {
  const session = props.session;
  return session && 'model' in session && typeof session.model === 'string' ? session.model : '';
});
const sessionThinking = computed(() => {
  const session = props.session;
  return session && 'reasoning' in session && typeof session.reasoning === 'string' ? session.reasoning : '';
});
const siteModel = computed(() => (models.value.length ? (state.defaultModel.value ?? '') : ''));
const inheritedModel = computed(() =>
  existing.value ? sessionModel.value : hasModel(rememberedModel.value) ? rememberedModel.value : siteModel.value
);
const modelOverride = computed(() => (hasModel(props.draft.model) ? props.draft.model : ''));
const model = computed(() => modelOverride.value || inheritedModel.value);
const modelChanged = computed(() => !!modelOverride.value && modelOverride.value !== inheritedModel.value);
const modelLabel = (id: string) => state.getModelInfo(id)?.label || id;
const availableThinking = computed(() => {
  if (!model.value) return [];
  return state
    .modelReasoningOptions(model.value)
    .filter((value): value is (typeof levels)[number] => levels.some((level) => level === value));
});
const automaticThinking = computed<Thinking>(() => {
  // Avoid resetting an existing session's thinking even if its value is no
  // longer in the catalogue; only suggest a new default when changing model.
  if (existing.value && !modelChanged.value) return undefined;
  const options = availableThinking.value;
  if (
    !existing.value &&
    model.value === rememberedModel.value &&
    rememberedThinking.value &&
    options.includes(rememberedThinking.value)
  )
    return rememberedThinking.value;
  return options.includes('medium') ? 'medium' : options[0];
});
const thinkingOverride = computed(() =>
  props.draft.reasoning && availableThinking.value.includes(props.draft.reasoning) ? props.draft.reasoning : undefined
);
const sessionIsUnchanged = computed(() => existing.value && !modelChanged.value);
const inheritedThinking = computed(
  () => automaticThinking.value ?? (sessionIsUnchanged.value ? sessionThinking.value : '')
);
const selectedThinking = computed({
  get: () => thinkingOverride.value,
  set: (value) => {
    props.draft.reasoning = value;
  },
});
const thinking = computed(() => selectedThinking.value ?? inheritedThinking.value);
const thinkingLabel = (level: string) =>
  level === 'xhigh' ? 'X-High' : level.charAt(0).toUpperCase() + level.slice(1);
const selectionLabel = computed(() =>
  [modelLabel(model.value) || 'Model', thinkingLabel(thinking.value)].filter(Boolean).join(' · ')
);
function selectModel(event: Event) {
  props.draft.model = (event.target as HTMLSelectElement).value;
  props.draft.reasoning = undefined;
}
function rememberDefaults() {
  if (!model.value) return;
  rememberedModel.value = model.value;
  rememberedThinking.value = thinkingOverride.value ?? automaticThinking.value;
}
function resetDefaults() {
  rememberedModel.value = '';
  rememberedThinking.value = undefined;
  props.draft.model = '';
  props.draft.reasoning = undefined;
}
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
  if (props.draft.manual) return forum.value ? 'Selected manually' : 'Selected forum unavailable · choose another';
  if (checking.value) return 'Checking context…';
  const r = result.value;
  if (r.winner) return 'Suggested ' + r.winner.name + ' · matched “' + r.winner.hits.slice(0, 2).join('”, “') + '”';
  return (
    (r.ambiguous ? 'Multiple matches' : props.draft.text ? 'No specific match' : 'Automatic context') +
    ' · ' +
    (forum.value ? 'default: ' + forum.value.name : 'no available default · choose a working context to send')
  );
});
function submit() {
  if (props.blocked || props.draft.locked) return;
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
    model: props.active ? '' : existing.value ? (modelChanged.value ? modelOverride.value : '') : model.value,
    reasoning: props.active ? undefined : (thinkingOverride.value ?? automaticThinking.value),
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
      <button
        type="button"
        class="model"
        :title="selectionLabel"
        :aria-label="'Model and chat settings: ' + selectionLabel"
        @click="settings?.showModal()"
      >
        {{ selectionLabel }} ▾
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
      <button class="primary" :disabled="blocked || draft.locked || !draft.text.trim() || (!forum && !checking)">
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
        >Model<select :value="modelOverride" :disabled="active || draft.locked || !models.length" @change="selectModel">
          <option value="">
            {{
              existing
                ? 'Session model'
                : rememberedModel === inheritedModel && inheritedModel
                  ? 'Remembered model'
                  : 'Site default'
            }}{{ inheritedModel ? ' · ' + modelLabel(inheritedModel) : '' }}
          </option>
          <option v-for="m in models" :key="m.id" :value="m.id">{{ m.label || m.id }}</option>
        </select></label
      >
      <label
        >Thinking level<select
          v-model="selectedThinking"
          :disabled="active || draft.locked || !availableThinking.length"
        >
          <option :value="undefined">
            {{ sessionIsUnchanged ? 'Session thinking' : 'Automatic'
            }}{{ inheritedThinking ? ' · ' + thinkingLabel(inheritedThinking) : '' }}
          </option>
          <option v-for="level in availableThinking" :key="level" :value="level">{{ thinkingLabel(level) }}</option>
        </select></label
      >
      <label><input type="checkbox" v-model="enter" /> Enter sends on desktop (Shift+Enter adds a line)</label>
      <p v-if="existing">Model and thinking changes apply to this chat on the next send.</p>
      <template v-else>
        <p>Model and thinking changes apply only to this chat unless you save them for new chats on this device.</p>
        <div class="chat-row">
          <button :disabled="!model || draft.locked" type="button" @click="rememberDefaults">
            Remember for new chats
          </button>
          <button type="button" :disabled="draft.locked" @click="resetDefaults">Use site defaults</button>
        </div>
        <p v-if="rememberedModel" role="status">
          Saved for new chats: {{ modelLabel(rememberedModel)
          }}{{ rememberedThinking ? ' · ' + thinkingLabel(rememberedThinking) : '' }}
        </p>
      </template>
      <p>Ctrl/⌘+Enter always sends.</p>
      <p>
        Context selects the workspace and eventual thread destination, not an immediate post. History expires, but
        memories, external actions and backups can outlive it. Private uploads expire separately after one week.
      </p>
      <button type="button" class="primary" @click="settings?.close()">Done</button>
    </dialog>
  </form>
</template>
