<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';

import ChatActivity from '../components/ChatActivity.vue';
import ChatComposer from '../components/ChatComposer.vue';
import ChatSignal from '../components/ChatSignal.vue';
import RenderedContent from '../components/RenderedContent.vue';
import { useForumState } from '../composables/useForumState';
import { useMarkdown } from '../composables/useMarkdown';
import { useTemporaryChat } from '../composables/useTemporaryChat';

import '../styles/monika-chat.css';

const props = defineProps<{ compact?: boolean }>();
const {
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
} = useTemporaryChat(!!props.compact);
const isAdmin = computed(() => state.currentUser.value?.kind === 'admin');
const state = useForumState();
const { renderContent } = useMarkdown();
const forum = computed(() => contexts.value.find((f) => f.id === selected.value?.forumId));
const log = ref<HTMLElement>(),
  promotion = ref<HTMLDialogElement>(),
  historyDialog = ref<HTMLDialogElement>(),
  more = ref<HTMLDialogElement>();
const follow = ref(true);
const previews = ref(true);
watch(
  owner,
  (user) => {
    try {
      previews.value = localStorage.getItem('chat-hide-recents:' + user) !== '1';
    } catch {
      previews.value = true;
    }
  },
  { immediate: true }
);
function togglePreviews() {
  previews.value = !previews.value;
  try {
    localStorage.setItem('chat-hide-recents:' + owner.value, previews.value ? '0' : '1');
  } catch {
    /* Optional device preference */
  }
}
function bottom() {
  if (log.value) log.value.scrollTop = log.value.scrollHeight;
  follow.value = true;
}
function track() {
  const el = log.value;
  if (el) follow.value = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
}
watch(id, () => {
  follow.value = true;
  historyDialog.value?.close();
  more.value?.close();
});
watch(current, async () => {
  if (follow.value) {
    await nextTick();
    bottom();
  }
});
watch(promoting, async (yes) => {
  await nextTick();
  if (yes) promotion.value?.showModal();
  else promotion.value?.close();
});
const time = (n: number | string) => new Date(n).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
function day(n: number) {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const date = new Date(n).toDateString();
  return date === new Date().toDateString() ? 'Today' : date === yesterday.toDateString() ? 'Yesterday' : 'Earlier';
}
const recent = computed(() =>
  chats.value.slice(0, props.compact ? 3 : undefined).map((c, i) => ({
    ...c,
    group: !i || day(chats.value[i - 1]!.updated) !== day(c.updated) ? day(c.updated) : '',
    context: contexts.value.find((f) => f.id === c.forumId)?.name,
  }))
);
const root = ref<HTMLElement>();
function resize() {
  const vp = window.visualViewport;
  if (vp && vp.scale === 1) root.value?.style.setProperty('--chat-height', vp.height + 'px');
}
const manifest = document.createElement('link');
onMounted(() => {
  if (props.compact) return;
  manifest.rel = 'manifest';
  manifest.href = '/chat.webmanifest';
  document.head.append(manifest);
  resize();
  window.visualViewport?.addEventListener('resize', resize);
});
onUnmounted(() => {
  manifest.remove();
  window.visualViewport?.removeEventListener('resize', resize);
});
</script>
<template>
  <section ref="root" class="talk" :class="compact ? 'quick-chat' : 'full-chat'" aria-label="Monika Chat">
    <header class="chat-row chat-bar">
      <RouterLink v-if="!compact" to="/">‹ Forums</RouterLink><strong>Monika Chat</strong>
      <RouterLink v-if="compact" to="/chat">Open chat ↗</RouterLink>
      <template v-else
        ><button class="mobile-history" @click="historyDialog?.showModal()">Recent</button
        ><RouterLink v-if="id" to="/chat">＋ New chat</RouterLink></template
      >
    </header>
    <div class="chat-main">
      <div v-if="selected" class="chat-row chat-heading">
        <div class="chat-title">
          <strong :title="selected.preview">{{ selected.preview }}</strong>
          <small>Expires {{ new Date(selected.expires).toLocaleDateString() }}</small>
        </div>
        <button :disabled="active || !!busy || !current?.messages?.length || !forum" @click="act('title')">
          Turn into forum thread
        </button>
        <button aria-label="Conversation options" @click="more?.showModal()">•••</button>
      </div>
      <dialog ref="more" aria-label="Conversation options" closedby="any">
        <h3>Temporary conversation</h3>
        <p>{{ forum?.name }} · Expires {{ selected && new Date(selected.expires).toLocaleString() }}</p>
        <p>Deletion does not undo actions, remove memories or delete User Files.</p>
        <div class="chat-row">
          <button
            :disabled="active || !!busy"
            @click="
              more?.close();
              act('delete');
            "
          >
            Delete conversation</button
          ><button @click="more?.close()">Close</button>
        </div>
      </dialog>
      <dialog ref="promotion" aria-label="Turn into forum thread" @close="promoting = false">
        <form @submit.prevent="act('promote')">
          <h3>Turn into forum thread</h3>
          <p>
            Publish the entire exchange and available attachments to <b>{{ forum?.name }} ({{ forum?.visibility }})</b>?
            The session will be archived. Continue in the new thread.
          </p>
          <p>Expired uploads are not included.</p>
          <label>Thread title<input v-model="title" required maxlength="160" aria-label="Thread title" /></label>
          <p v-if="error" role="alert">{{ error }}</p>
          <div class="chat-row">
            <button type="button" :disabled="!!busy" @click="promoting = false">Cancel</button
            ><button class="primary" :disabled="!!busy || !title.trim()">Create thread</button>
          </div>
        </form>
      </dialog>
      <div v-if="selected" ref="log" class="chat-log" role="log" aria-label="Conversation" @scroll="track">
        <article v-for="m in current?.messages" :key="m.id" v-memo="[m.id, m.text, m.file?.id]" :class="m.role">
          <div class="chat-row chat-by">
            <time :datetime="m.timestamp" :title="new Date(m.timestamp).toLocaleString()">{{ time(m.timestamp) }}</time
            ><b>{{ m.role === 'user' ? 'You' : 'Monika' }}</b>
          </div>
          <div class="vb-post-text"><RenderedContent :html="renderContent(m.text)" /></div>
          <a v-if="m.file" :href="'/api/user-files/' + encodeURIComponent(m.file.id)" download
            >↓ {{ m.file.filename }}</a
          >
        </article>
      </div>
      <template v-else-if="!compact">
        <div v-if="loading || id" class="chat-status" role="status">
          {{ loading ? 'Loading…' : 'Conversation unavailable' }}
        </div>
        <ChatSignal v-else :sending="!!busy" />
      </template>
      <ChatActivity
        v-if="current"
        :key="id"
        :snapshot="current"
        :busy="busy"
        :admin="isAdmin"
        :follow="follow"
        @latest="bottom"
        @stop="act('stop')"
      />
      <div v-if="error && !promoting" role="alert">
        {{ error }} <button :disabled="!!busy" @click="load">Reconnect</button>
      </div>
      <ChatComposer
        v-if="owner && (!id || current)"
        :key="owner + ':' + id"
        :owner="owner"
        :draft="draft"
        :contexts="contexts"
        :fixed="selected?.forumId ?? ''"
        :session="current"
        :active="active && (!current?.activity || current.activity === 'responding')"
        :blocked="
          (active && current?.activity != null && current.activity !== 'responding') ||
          current?.activity === 'stopping' ||
          current?.activity === 'uncertain'
        "
        :busy="busy"
        :compact="!!compact"
        @send="act('send', $event)"
        @stop="act('stop')"
      />
    </div>
    <nav v-if="compact && recent.length" class="chat-row quick-history">
      <button :aria-expanded="previews" @click="togglePreviews">Recent {{ previews ? '▾' : '▸' }}</button
      ><template v-if="previews"
        ><RouterLink v-for="c in recent" :key="c.id" :to="'/chat/' + c.id">{{ c.preview }}</RouterLink></template
      >
    </nav>
    <template v-if="!compact"
      ><component
        :is="mode"
        v-for="mode in ['aside', 'dialog']"
        :key="mode"
        :ref="
          (el: unknown) => {
            if (mode === 'dialog') historyDialog = el as HTMLDialogElement;
          }
        "
        class="chat-history"
        aria-label="Recent chats"
        closedby="any"
      >
        <div class="chat-row">
          <b>Recent chats</b><button v-if="mode === 'dialog'" @click="historyDialog?.close()">Close</button>
        </div>
        <p v-if="!recent.length">No recent conversations.</p>
        <template v-for="c of recent" :key="c.id"
          ><h4 v-if="c.group">{{ c.group }}</h4>
          <RouterLink
            :to="'/chat/' + c.id"
            :title="'Expires ' + new Date(c.expires).toLocaleString()"
            @click="historyDialog?.close()"
            ><strong>{{ c.active ? '● ' : '' }}{{ c.preview }}</strong
            ><small>{{ c.context }} · {{ time(c.updated) }}</small></RouterLink
          ></template
        >
        <RouterLink class="legacy" to="/rooms">Member rooms ↗</RouterLink>
      </component></template
    >
  </section>
</template>
