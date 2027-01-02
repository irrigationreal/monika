<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';

import { SecretGrantWriteSchema } from '@irrigationreal/codex-forum-contracts';

import { useTheme } from '../composables/useTheme';
import { api } from '../lib/apiClient';
import ConfirmationDialog from './ConfirmationDialog.vue';

import '../styles/secrets.css';

const props = defineProps<{ revision: number }>();
const { resolvedTone } = useTheme();
const state = ref<Awaited<ReturnType<typeof api.secretGrants>>>();
const rows = computed(() => {
  const data = state.value;
  if (!data?.available) return [];
  const byId = new Map(data.items.map((item) => [item.id, item]));
  return data.secrets.map((secret) => ({ secret, grant: byId.get(secret.id) }));
});
const names = computed(() => new Map(rows.value.map(({ secret }) => [secret.id, secret.name])));
const editing = ref<string>();
const alias = ref('');
const description = ref('');
const revoking = ref<{ id: string; alias: string }>();
const loading = ref(false);
const saving = ref(false);
const busy = computed(() => loading.value || saving.value);
const error = ref('');
const feedback = ref('');
const refreshButton = ref<HTMLButtonElement>();
let loadGeneration = 0;

function closeEditor(): void {
  editing.value = undefined;
  alias.value = description.value = '';
}

async function refresh(): Promise<void> {
  const generation = ++loadGeneration;
  loading.value = true;
  error.value = '';
  try {
    const result = await api.secretGrants();
    if (generation !== loadGeneration) return;
    state.value = result;
    if (editing.value && !rows.value.some(({ secret }) => secret.id === editing.value)) closeEditor();
  } catch {
    if (generation !== loadGeneration) return;
    state.value = undefined;
    closeEditor();
    error.value = 'Could not load general access. Refresh to check its status.';
  } finally {
    if (generation === loadGeneration) loading.value = false;
  }
}

async function change(id: string, revoke: boolean): Promise<void> {
  if (busy.value || !state.value?.available) return;
  const input = SecretGrantWriteSchema.safeParse({ alias: alias.value, description: description.value });
  if (!revoke && !input.success) {
    error.value =
      'Use a lowercase alias with 1–64 characters, starting with a letter, and up to 512 characters of description.';
    return;
  }
  saving.value = true;
  feedback.value = error.value = '';
  try {
    if (revoke) await api.revokeSecretGrant(id);
    else if (input.success) await api.setSecretGrant(id, input.data);
    closeEditor();
    feedback.value = revoke ? 'General access revoked.' : 'General access saved.';
    await refresh();
  } catch {
    ++loadGeneration;
    loading.value = false;
    state.value = undefined;
    closeEditor();
    error.value = 'Change not confirmed. Refresh before retrying. Aliases must be unique across the runtime.';
  } finally {
    revoking.value = undefined;
    saving.value = false;
  }
  await nextTick();
  refreshButton.value?.focus();
}

function edit(id: string, currentAlias = '', currentDescription = ''): void {
  feedback.value = error.value = '';
  editing.value = id;
  alias.value = currentAlias;
  description.value = currentDescription;
}

function localTime(at: string): string {
  // SQLite's CURRENT_TIMESTAMP is UTC without a suffix. Also accept ISO timestamps.
  const date = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(at) ? at.replace(' ', 'T') + 'Z' : at);
  return Number.isNaN(date.valueOf()) ? at : date.toLocaleString();
}

watch(() => props.revision, refresh, { immediate: true });
</script>

<template>
  <section class="secret-panel" :style="{ colorScheme: resolvedTone }" aria-labelledby="secret-grants-title">
    <header class="secret-line secret-heading">
      <h2 id="secret-grants-title">General runtime access</h2>
      <button
        ref="refreshButton"
        class="vb-btn vb-btn-secondary"
        :disabled="busy || !!editing"
        @click="
          feedback = '';
          refresh();
        "
      >
        Refresh
      </button>
    </header>
    <p class="secret-note">
      By default, personal secrets are private. You can grant access to your own secrets here. General access lets any
      program in the trusted runtime obtain the plaintext value. It is not limited to this forum, topic, or tool. Use it
      only for credentials you trust the whole runtime to use.
    </p>
    <p v-if="feedback" role="status">{{ feedback }}</p>
    <p v-if="error" class="vb-login-error" role="alert">{{ error }}</p>
    <p v-if="loading && !state" role="status">Loading general access…</p>
    <p v-else-if="state && !state.available">
      General access requires credentiald. You can still manage personal secrets below.
    </p>
    <template v-else-if="state?.available">
      <p v-if="!rows.length">Add a personal secret below to grant access.</p>
      <ul v-else class="secret-list">
        <li v-for="{ secret, grant } in rows" :key="secret.id">
          <div class="secret-line">
            <div>
              <strong>{{ secret.name }}</strong>
              <span class="secret-state" :class="{ 'is-inactive': !grant }">{{
                grant ? 'General access' : 'Private'
              }}</span>
              <small v-if="!secret.enabled || (secret.expiresAt && Date.parse(secret.expiresAt) <= Date.now())">
                {{ secret.enabled ? 'Expired' : 'Disabled' }} — unavailable for checkout
              </small>
              <template v-if="grant">
                <code>{{ grant.alias }}</code>
                <small v-if="grant.description">{{ grant.description }}</small>
              </template>
            </div>
            <div class="secret-actions" role="group" :aria-label="`General access for ${secret.name}`">
              <button
                class="vb-btn vb-btn-secondary"
                :disabled="busy || !!editing"
                @click="edit(secret.id, grant?.alias, grant?.description)"
              >
                {{ grant ? 'Edit grant' : 'Grant access' }}
              </button>
              <button v-if="grant" class="vb-btn vb-btn-danger" :disabled="busy || !!editing" @click="revoking = grant">
                Revoke access
              </button>
            </div>
          </div>
          <form v-if="editing === secret.id" class="secret-form" @submit.prevent="change(secret.id, false)">
            <h3>{{ grant ? 'Edit grant for' : 'Grant general access to' }} {{ secret.name }}</h3>
            <div class="secret-fields">
              <label>
                Alias (unique across the runtime)
                <input v-model.trim="alias" required maxlength="64" :disabled="busy" autocomplete="off" />
              </label>
              <label>
                Usage description (optional)
                <input v-model="description" maxlength="512" :disabled="busy" autocomplete="off" />
              </label>
            </div>
            <p>Use lowercase letters, digits, hyphens, and underscores in the alias; start with a letter.</p>
            <p>Runtime programs can see these fields. Do not include the secret value.</p>
            <div class="secret-actions">
              <button class="vb-btn" :disabled="busy || !alias">
                {{ grant ? 'Save grant' : 'Grant general access' }}
              </button>
              <button type="button" class="vb-btn vb-btn-secondary" :disabled="busy" @click="closeEditor">
                Cancel
              </button>
            </div>
          </form>
        </li>
      </ul>
      <details class="secret-activity">
        <summary>Recent checkouts ({{ state.history.length }})</summary>
        <p>
          Checkouts record when the runtime obtained a value, not whether a program or provider used it successfully.
        </p>
        <ul v-if="state.history.length" class="secret-list">
          <li v-for="(event, index) in state.history" :key="index" class="secret-line">
            <span>{{ names.get(event.id) }}</span>
            <time>{{ localTime(event.at) }}</time>
          </li>
        </ul>
      </details>
    </template>
    <ConfirmationDialog
      v-if="revoking"
      :open="true"
      :title="`Revoke access to ${revoking.alias}?`"
      message="This blocks future checkouts. It does not invalidate copies the runtime already obtained or revoke access at the provider."
      confirm-label="Revoke access"
      :pending="saving"
      @cancel="revoking = undefined"
      @confirm="change(revoking.id, true)"
    />
  </section>
</template>
