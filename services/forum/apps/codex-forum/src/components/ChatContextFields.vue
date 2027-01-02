<script setup lang="ts">
import { computed, ref, watch } from 'vue';

import { compileContexts, emptyPolicy, normalizeTerm } from '../lib/chatContext';

import type { AdminForumDto } from '../lib/apiClient';
import type { Policy } from '../lib/chatContext';

const props = defineProps<{ forums: AdminForumDto[]; id?: string; name: string; archived: boolean }>();
const policy = defineModel<Policy>({ required: true });
const raw = ref(policy.value.terms.join(', '));
const sample = ref('');
watch(
  () => policy.value,
  () => {
    raw.value = policy.value.terms.join(', ');
    sample.value = '';
  }
);
function update(event: Event) {
  policy.value.terms = [
    ...new Set((event.target as HTMLTextAreaElement).value.split(/[,\n]/).map(normalizeTerm).filter(Boolean)),
  ];
}
const options = computed(() => {
  const other = props.forums
    .filter((f) => f.id !== props.id && f.status === 'active')
    .map((f) => ({
      id: f.id,
      name: f.name,
      visibility: f.visibility,
      chatContext: {
        ...(f.chatContext ?? emptyPolicy()),
        fallback: !policy.value.fallback && !!f.chatContext?.fallback,
      },
    }));
  if (!props.archived)
    other.push({
      id: props.id ?? 'new',
      name: props.name || 'New forum',
      visibility: 'admin',
      chatContext: policy.value,
    });
  return other;
});
const overlap = computed(() =>
  options.value
    .filter(
      (f) =>
        f.id !== (props.id ?? 'new') &&
        f.chatContext.enabled &&
        [f.name, ...f.chatContext.terms].some((t) =>
          [props.name, ...policy.value.terms].map(normalizeTerm).includes(normalizeTerm(t))
        )
    )
    .map((f) => f.name)
);
const classify = computed(() => compileContexts(options.value));
const preview = computed(() => classify.value(sample.value));
</script>
<template>
  <fieldset class="context-fields">
    <legend>Monika Chat</legend>
    <label><input type="checkbox" v-model="policy.enabled" /> Automatically match this forum’s name and terms</label>
    <label
      >Trigger terms<textarea
        rows="3"
        v-model="raw"
        @input="update"
        placeholder="Separate words or phrases with commas or new lines"
      />
    </label>
    <small
      >Up to 200 phrases of 100 characters. Visible to eligible chat users. Disabling matching still allows manual
      selection.</small
    >
    <span v-if="policy.enabled && overlap.length"
      >Shared terms with {{ overlap.join(', ') }} — test for ambiguity below.</span
    >
    <label
      ><input type="checkbox" v-model="policy.fallback" :disabled="archived && !policy.fallback" /> Site default when
      matching is inconclusive (replaces previous default)</label
    >
    <label
      >Test matching across active forums<input type="text" v-model="sample" placeholder="Try a message locally…"
    /></label>
    <output v-if="sample"
      >{{ preview.ambiguous ? 'Ambiguous' : preview.winner ? 'Suggested' : 'No match' }} →
      {{ options.find((f) => f.id === preview.id)?.name ?? 'Manual selection'
      }}<span v-for="r in preview.ranked" :key="r.id"
        >{{ r.name }} ({{ r.score }}): {{ r.hits.join(', ') }}</span
      ></output
    >
  </fieldset>
</template>
<style scoped>
.context-fields {
  display: grid;
  gap: 8px;
  min-width: 0;
  margin: 10px 0;
  border: 1px solid var(--border-default);
  padding: 12px;
  overflow-wrap: anywhere;
}
.context-fields :is(textarea, input[type='text']) {
  display: block;
  box-sizing: border-box;
  width: 100%;
  padding: 7px;
  color: var(--text-primary);
  background: var(--bg-input);
  border: 1px solid var(--border-default);
}
output span {
  display: block;
}
</style>
