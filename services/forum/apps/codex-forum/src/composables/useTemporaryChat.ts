import { computed, onUnmounted, reactive, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { api } from '../lib/apiClient';
import { createClientOperationId } from '../lib/clientOperationId';
import { useForumState } from './useForumState';

import type {
  ChatContextOption,
  TemporaryChatRequest,
  TemporaryChatResponse,
  TemporaryChatSummary,
} from '@irrigationreal/codex-forum-contracts';

export type Thinking = Extract<TemporaryChatRequest, { action: 'create' | 'send' | 'steer' }>['reasoning'];
function newDraft() {
  return reactive({
    text: '',
    manual: '',
    model: '',
    reasoning: undefined as Thinking,
    file: undefined as File | undefined,
    upload: '',
    pending: undefined as { id: string; forumId: string; text: string; file: File | undefined } | undefined,
    review: false,
    locked: false,
  });
}
const drafts = new Map<string, ReturnType<typeof newDraft>>();
export function clearChatDrafts() {
  drafts.clear();
}
function draftFor(id: string) {
  const draft = drafts.get(id) ?? newDraft();
  drafts.set(id, draft);
  return draft;
}
async function request(input: TemporaryChatRequest) {
  const result = await api.temporaryChat(input);
  if (result.error) throw new Error(result.error);
  return result;
}

export function useTemporaryChat(compact: boolean) {
  const state = useForumState();
  const router = useRouter();
  const route = useRoute();
  const owner = computed(() => state.currentUser.value?.id);
  const id = computed(() => (compact ? '' : String(route.params['chatId'] ?? '')));
  const draft = shallowRef(newDraft());
  const chats = ref<TemporaryChatSummary[]>([]);
  const contexts = shallowRef<ChatContextOption[]>([]);
  const current = shallowRef<TemporaryChatResponse>();
  const selected = computed(() => current.value?.chat ?? chats.value.find((c) => c.id === id.value));
  const active = computed(
    () => !!selected.value?.active || current.value?.activity === 'stopping' || current.value?.activity === 'uncertain'
  );
  const loading = ref(false),
    busy = ref(''),
    error = ref(''),
    promoting = ref(false),
    title = ref('');
  let generation = 0;
  let timer: number | undefined;
  function invalidate() {
    window.clearTimeout(timer);
    return ++generation;
  }
  function report(e: unknown) {
    error.value = e instanceof Error ? e.message : 'Chat unavailable';
  }
  async function read(epoch: number) {
    const chat = selected.value;
    if (!chat) return;
    try {
      const result = await request({ action: 'read', id: chat.id, forumId: chat.forumId });
      if (epoch !== generation) return;
      current.value = result;
      error.value = result.failure ? 'Response failed. Review the conversation before sending again.' : '';
      if (result.chat) {
        chats.value = chats.value
          .map((c) => (c.id === chat.id ? result.chat! : c))
          .sort((a, b) => b.updated - a.updated);
      }
      if (active.value && result.activity !== 'uncertain') timer = window.setTimeout(() => void read(epoch), 1300);
    } catch (e) {
      if (epoch !== generation) return;
      report(e);
      if (active.value) timer = window.setTimeout(() => void read(epoch), 5000);
    }
  }
  async function load() {
    const epoch = invalidate();
    loading.value = true;
    busy.value = '';
    error.value = '';
    current.value = undefined;
    chats.value = [];
    contexts.value = [];
    promoting.value = false;
    draft.value = draftFor(id.value);
    if (!owner.value) {
      loading.value = false;
      return;
    }
    try {
      const result = await request({ action: 'list' });
      if (epoch !== generation) return;
      contexts.value = result.contexts ?? [];
      chats.value = result.chats ?? [];
      if (id.value && !selected.value) {
        // Legacy room identifiers can also be UUIDs. Only redirect to a visible room.
        const categories = await api.listChatCategories().catch(() => null);
        for (const category of categories?.items ?? []) {
          if (epoch !== generation) return;
          const rooms = await api.listChatRooms(category.id).catch(() => null);
          if (epoch !== generation) return;
          if (rooms?.items.some((r) => r.id === id.value)) {
            await router.replace({ name: 'chat.room', params: { roomId: id.value } });
            return;
          }
        }
        throw new Error('Chat unavailable or expired.');
      }
      if (id.value) await read(epoch);
    } catch (e) {
      if (epoch === generation) report(e);
    } finally {
      if (epoch === generation) loading.value = false;
    }
  }
  watch([id, owner], load, { immediate: true, flush: 'sync' });
  onUnmounted(invalidate);
  function recoverCreated(d: ReturnType<typeof newDraft>, chatId: string) {
    // Session creation precedes prompt dispatch; existence alone doesn't prove
    // acceptance. Move an unchanged draft with the chat for explicit review.
    const recovered = draftFor(chatId);
    if (!recovered.text && d.text.trim() === d.pending?.text && d.file === d.pending.file) {
      Object.assign(recovered, { text: d.text, file: d.file, upload: d.upload, review: true });
      Object.assign(d, newDraft());
    } else d.pending = undefined;
    void router.push('/chat/' + chatId);
  }
  async function act(
    action: 'send' | 'stop' | 'delete' | 'promote' | 'title',
    options?: { forumId: string; model: string; reasoning: Thinking }
  ) {
    const chat = selected.value;
    const forumId = chat?.forumId ?? options?.forumId;
    const d = draft.value;
    if (!forumId || busy.value || loading.value || d.locked || (id.value && !chat)) return;
    if (
      active.value &&
      action !== 'stop' &&
      !(action === 'send' && (current.value?.activity ?? 'responding') === 'responding')
    )
      return;
    const text = d.text.trim();
    if (action === 'send' && (!text || !contexts.value.some((f) => f.id === forumId))) return;
    if (
      action === 'delete' &&
      !window.confirm('Delete this transcript? User Files, memories and external work will remain.')
    )
      return;
    if (action === 'promote' && !title.value.trim()) return;
    const key = { id: chat?.id ?? d.pending?.id ?? createClientOperationId(), forumId };
    const epoch = invalidate();
    busy.value = action === 'stop' ? 'Stopping…' : action === 'title' ? 'Suggesting title…' : 'Working…';
    error.value = '';
    d.locked = true;
    let submitted = false;
    try {
      if (!chat && d.pending) {
        const list = await request({ action: 'list' });
        if (epoch !== generation) return;
        if (list.chats?.some((c) => c.id === key.id)) {
          recoverCreated(d, key.id);
          return;
        }
        if (d.pending.forumId !== forumId || d.pending.text !== text || d.pending.file !== d.file) {
          d.pending = undefined;
          error.value = 'Previous chat not found. Review the edited draft and send again.';
          return;
        }
      }
      if (action === 'send' && d.file && !d.upload) {
        busy.value = 'Uploading…';
        const upload = await api.uploadUserFile(d.file, { expiration: 'one_week', visibility: 'private' });
        d.upload = upload.id;
        if (epoch !== generation) return;
        busy.value = 'Sending…';
      }
      if (action === 'send' && !chat) d.pending = { ...key, text, file: d.file };
      submitted = action === 'send';
      const result = await request(
        action === 'send'
          ? {
              ...key,
              action: !chat ? 'create' : active.value ? 'steer' : 'send',
              text,
              fileId: d.upload || undefined,
              model: options?.model || undefined,
              reasoning: options?.reasoning,
            }
          : action === 'promote'
            ? { ...key, action, title: title.value.trim() }
            : { ...key, action }
      );
      if (action === 'send') Object.assign(d, newDraft());
      if (epoch !== generation) return;
      if (action === 'stop' && result.chat) {
        current.value = result;
        if (active.value && result.activity !== 'uncertain') timer = window.setTimeout(() => void read(epoch), 2000);
        return;
      }
      if (action === 'title') {
        title.value = result.title || chat!.preview;
        promoting.value = true;
        return;
      }
      if (result.deleted || result.topicId) drafts.delete(id.value);
      if (result.topicId) await router.push({ name: 'topic.view', params: { topicId: result.topicId } });
      else if (result.deleted) await router.replace('/chat');
      else if (!chat) await router.push('/chat/' + key.id);
      else await read(epoch);
    } catch (e) {
      if (epoch !== generation) return;
      if (action === 'title') {
        title.value = chat!.preview;
        promoting.value = true;
        return;
      }
      if (submitted) {
        // Never replay an uncertain turn. Check server state before enabling a retry.
        if (chat) await read(epoch);
        else {
          const list = await request({ action: 'list' }).catch(() => null);
          if (epoch !== generation) return;
          if (list?.chats?.some((c) => c.id === key.id)) {
            recoverCreated(d, key.id);
            return;
          }
          // Preserve the create key: a request may still be committing.
        }
      } else if (active.value) await read(epoch);
      if (epoch === generation) {
        report(e);
        if (submitted) error.value += ' Check the transcript before retrying.';
      }
    } finally {
      d.locked = false;
      if (epoch === generation) busy.value = '';
    }
  }
  return {
    id,
    owner,
    chats,
    contexts,
    current,
    selected,
    active,
    loading,
    busy,
    error,
    promoting,
    title,
    load,
    act,
    draft,
  };
}
