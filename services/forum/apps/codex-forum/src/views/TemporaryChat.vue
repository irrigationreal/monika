<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import RenderedContent from '../components/RenderedContent.vue';
import { useForumState } from '../composables/useForumState';
import { useMarkdown } from '../composables/useMarkdown';
import { api } from '../lib/apiClient';
import { suggestContext } from '../lib/chatContext';
import { createClientOperationId } from '../lib/clientOperationId';

import type {
  TemporaryChatRequest,
  TemporaryChatResponse,
  TemporaryChatSummary,
} from '@irrigationreal/codex-forum-contracts';

const props = defineProps<{ compact?: boolean }>();
const router = useRouter();
const route = useRoute();
const state = useForumState();
const { renderContent } = useMarkdown();
const forums = computed(() => state.forums.value.filter((f) => f.status === 'active'));
const draft = ref('');
const manual = ref(false);
const model = ref('');
const reasoning = ref<'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | ''>('');
const attachment = ref<File>();
const fileInput = ref<HTMLInputElement>();
const title = ref('');
const promoting = ref(false);
async function suggestTitle() {
  const chat = selected.value;
  if (!chat) return;
  const epoch = generation;
  busy.value = true;
  try {
    const result = await request({ action: 'title', id: chat.id, forumId: chat.forumId });
    if (epoch === generation) title.value = result.title ?? chat.preview;
  } catch {
    if (epoch === generation) title.value = chat.preview;
  } finally {
    if (epoch === generation) {
      busy.value = false;
      promoting.value = true;
    }
  }
}
function selectFile(event: Event) {
  attachment.value = (event.target as HTMLInputElement).files?.[0];
}

const context = ref('');
const chats = ref<TemporaryChatSummary[]>([]);
const current = ref<TemporaryChatResponse>();
const busy = ref(false);
const error = ref('');
const id = computed(() => (props.compact ? '' : String(route.params['chatId'] ?? '')));
const selected = computed(() => current.value?.chat ?? chats.value.find((c) => c.id === id.value));
const active = computed(() => selected.value?.active);
const messages = computed(() => current.value?.messages ?? []);
const forum = computed(() => forums.value.find((f) => f.id === (selected.value?.forumId ?? context.value)));
const log = ref<HTMLElement>();
let generation = 0;
let timer: number | undefined;
let debounce: number | undefined;
watch(
  [draft, forums],
  () => {
    window.clearTimeout(debounce);
    debounce = window.setTimeout(() => {
      if (!id.value && !manual.value) context.value = suggestContext(draft.value, forums.value);
    }, 350);
  },
  { immediate: true }
);
async function request(input: TemporaryChatRequest) {
  const result = await api.temporaryChat(input);
  if (result.error) throw new Error(result.error);
  return result;
}
function show(e: unknown) {
  error.value = e instanceof Error ? e.message : 'Chat unavailable';
}
async function load() {
  const epoch = ++generation;
  chats.value = [];
  window.clearTimeout(timer);
  attachment.value = undefined;
  if (fileInput.value) fileInput.value.value = '';
  promoting.value = false;
  model.value = '';
  reasoning.value = '';
  current.value = undefined;
  error.value = '';
  manual.value = false;
  draft.value = '';
  busy.value = false;
  context.value = suggestContext('', forums.value);
  try {
    const result = await request({ action: 'list' });
    if (epoch !== generation) return;
    chats.value = result.chats ?? [];
    if (id.value) await read(epoch);
  } catch (e) {
    if (epoch === generation) show(e);
  }
}
async function read(epoch: number) {
  const chat = selected.value;
  if (!chat) throw new Error('Chat unavailable or expired.');
  const result = await request({ action: 'read', id: chat.id, forumId: chat.forumId });
  if (epoch !== generation) return;
  const bottom = !log.value || log.value.scrollTop + log.value.clientHeight >= log.value.scrollHeight - 40;
  current.value = result;
  if (bottom)
    await nextTick(() => {
      if (log.value) log.value.scrollTop = log.value.scrollHeight;
    });
  if (result.failure) error.value = 'The response failed. Check the conversation before retrying.';
  if (result.chat?.active && epoch === generation)
    timer = window.setTimeout(
      () =>
        void read(epoch).catch((e) => {
          if (epoch === generation) show(e);
        }),
      1300
    );
}
async function act(action: 'send' | 'stop' | 'delete' | 'promote') {
  if (busy.value) return;
  const chat = selected.value;
  const text = draft.value.trim();
  const forumId = chat?.forumId ?? context.value;
  if (!forumId || (action === 'send' && !text) || (!chat && id.value)) return;
  const key = { id: chat?.id ?? createClientOperationId(), forumId };
  if (action === 'delete' && !window.confirm('Delete this transcript? Memories and external work are not deleted.'))
    return;
  if (action === 'promote' && !title.value.trim()) return;
  busy.value = true;
  error.value = '';
  window.clearTimeout(timer);
  const epoch = ++generation;
  try {
    const upload =
      action === 'send' && attachment.value
        ? await api.uploadUserFile(attachment.value, { expiration: 'one_week', visibility: 'private' })
        : null;
    if (epoch !== generation) return;
    const result = await request(
      action === 'send'
        ? {
            ...key,
            action: !chat ? 'create' : active.value ? 'steer' : 'send',
            text,
            fileId: upload?.id,
            model: model.value || undefined,
            reasoning: reasoning.value || undefined,
          }
        : action === 'promote'
          ? { ...key, action, title: title.value }
          : { ...key, action }
    );
    if (epoch !== generation) return;
    if (action === 'send') {
      draft.value = '';
      attachment.value = undefined;
      if (fileInput.value) fileInput.value.value = '';
    }
    if (result.topicId) await router.push({ name: 'topic.view', params: { topicId: result.topicId } });
    else if (result.deleted) await router.push('/talk');
    else if (!chat) await router.push(`/talk/${key.id}`);
    else await read(epoch);
  } catch (e) {
    if (epoch === generation) show(e);
  } finally {
    if (epoch === generation) busy.value = false;
  }
}
onMounted(() => {
  if (!props.compact) void state.loadForums({ includeArchived: false });
  void load();
});
watch([id, () => state.currentUser.value?.id], load);
onUnmounted(() => {
  generation++;
  window.clearTimeout(timer);
  window.clearTimeout(debounce);
});
</script>
<template>
  <section class="talk" aria-label="Monika Chat">
    <header>
      <b>Monika Chat</b><RouterLink v-if="id" to="/talk">New chat</RouterLink
      ><RouterLink v-if="compact" to="/talk">All recent chats →</RouterLink>
    </header>
    <template v-if="selected">
      <div class="line">
        <b>{{ forum?.name }}</b> · Expires {{ new Date(selected.expires).toLocaleString() }}
        <button class="vb-small-btn" :disabled="active || busy || !messages.length" @click="suggestTitle">
          Turn into forum thread
        </button>
        <button class="vb-small-btn" :disabled="active || busy" @click="act('delete')">Delete</button>
      </div>
      <form v-if="promoting" class="line" @submit.prevent="act('promote')">
        <strong
          >Publish the full exchange and available attachments to {{ forum?.name }} ({{ forum?.visibility }}) and
          archive the session?</strong
        >
        <input v-model="title" required maxlength="160" aria-label="Thread title" style="flex: 1" />
        <button type="button" class="vb-small-btn" @click="promoting = false">Cancel</button
        ><button :disabled="busy" class="vb-small-btn">Create thread</button>
      </form>
      <div ref="log" class="transcript" role="log">
        <article v-for="m in messages" :key="m.id">
          <b>{{ m.role === 'user' ? 'You' : 'Monika' }}</b> · {{ new Date(m.timestamp).toLocaleString() }}
          <RenderedContent :html="renderContent(m.text)" /><small v-if="m.file">Attached: {{ m.file.filename }}</small>
        </article>
        <p v-if="active" role="status">Response in progress…</p>
      </div>
    </template>
    <small v-if="current?.memoryEdits">Memory updates: {{ current.memoryEdits }}</small>
    <details v-if="current?.tools?.length">
      <summary>Recent tool activity</summary>
      {{ current.tools.join(' · ') }}
    </details>
    <form v-if="(!id || selected) && !promoting" @submit.prevent="act('send')">
      <textarea
        v-model="draft"
        :disabled="busy"
        maxlength="60000"
        rows="3"
        placeholder="What's on your mind?"
        aria-label="Message Monika"
        @keydown.ctrl.enter.prevent="act('send')"
      />
      <div class="line">
        <select v-if="!id" v-model="context" aria-label="Working context" @change="manual = true">
          <option value="" disabled>Choose context</option>
          <option v-for="f in forums" :key="f.id" :value="f.id">{{ f.name }}</option>
        </select>
        <small>Temporary history · Monika can remember individual details.</small>
        <button v-if="active" type="button" class="vb-small-btn" @click="act('stop')">Stop</button>
        <button class="vb-small-btn send" :disabled="busy || !draft.trim() || !forum">
          {{ busy ? 'Working…' : active ? 'Steer' : 'Send' }}
        </button>
      </div>
      <details>
        <summary>Model & attachment {{ attachment?.name }}</summary>
        <div class="line">
          <select v-model="model" aria-label="Model" :disabled="active">
            <option value="">Session model</option>
            <option v-for="m in state.modelCatalog.value?.items" :key="m.id" :value="m.id">
              {{ m.label || m.id }}
            </option>
          </select>
          <select v-model="reasoning" aria-label="Thinking level" :disabled="active">
            <option value="">Session thinking</option>
            <option v-for="level in ['off', 'minimal', 'low', 'medium', 'high', 'xhigh']" :key="level">
              {{ level }}
            </option>
          </select>
          <input ref="fileInput" type="file" aria-label="Attachment" @change="selectFile" />
          <small
            >Uploads use private User Files with a separate one-week expiry. Promote before the upload expires.</small
          >
        </div>
      </details>
    </form>
    <p v-if="error" role="alert">{{ error }} <button class="vb-small-btn" @click="load">Reload</button></p>
    <nav v-if="!id && chats.length">
      <b>Recent chats</b
      ><RouterLink v-for="chat in chats.slice(0, compact ? 3 : undefined)" :key="chat.id" :to="`/talk/${chat.id}`"
        >{{ chat.preview }} · expires {{ new Date(chat.expires).toLocaleDateString() }}</RouterLink
      >
    </nav>
  </section>
</template>
<style scoped>
.talk {
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  margin-bottom: 16px;
  padding: 14px;
  display: grid;
  gap: 12px;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
}
header,
.line {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
header {
  justify-content: space-between;
}
textarea {
  display: block;
  width: 100%;
  box-sizing: border-box;
  padding: 12px;
  resize: vertical;
  font: inherit;
  margin-bottom: 8px;
}
select {
  max-width: 100%;
}
.send {
  margin-left: auto;
}
.transcript {
  max-height: 57vh;
  overflow: auto;
  overscroll-behavior: contain;
}
article {
  border-bottom: 1px solid var(--border-default);
  padding: 14px 4px;
  overflow-wrap: anywhere;
}
nav {
  display: grid;
  gap: 6px;
  overflow-wrap: anywhere;
}
</style>
