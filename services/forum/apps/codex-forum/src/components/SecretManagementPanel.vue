<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';

import { useTheme } from '../composables/useTheme';
import { api } from '../lib/apiClient';
import ConfirmationDialog from './ConfirmationDialog.vue';

import type { SecretMetadataDto } from '../lib/apiClient';

import '../styles/secrets.css';

const nameInput = ref<HTMLInputElement>();
const feedback = ref('');
const pending = ref<{ secret: SecretMetadataDto; action: 'Delete' | 'Disable' | 'Replace' }>();
const { resolvedTone } = useTheme();

const props = withDefaults(defineProps<{ admin?: boolean }>(), { admin: false });
const emit = defineEmits<{ changed: [] }>();

const items = ref<SecretMetadataDto[]>([]);
const loading = ref(true);
const saving = ref(false);
const error = ref('');
const editingId = ref<string | null>(null);
const name = ref('');
const value = ref('');
const tags = ref('');
const expiresAt = ref('');

const drafting = computed(() => [editingId.value, name.value, value.value, tags.value, expiresAt.value].some(Boolean));
const needsRefresh = ref(false);
const heading = computed(() => (props.admin ? 'Personal secrets' : 'My Secrets'));
function resetForm(): void {
  editingId.value = null;
  name.value = '';
  value.value = '';
  tags.value = '';
  expiresAt.value = '';
}

function toLocalInput(value: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function edit(secret: SecretMetadataDto): void {
  feedback.value = '';
  void nextTick(() => nameInput.value?.focus());
  editingId.value = secret.id;
  name.value = secret.name;
  tags.value = secret.tags.join(', ');
  expiresAt.value = toLocalInput(secret.expiresAt);
  value.value = '';
  error.value = '';
}

function expiration(): string | null {
  return expiresAt.value ? new Date(expiresAt.value).toISOString() : null;
}

async function load(): Promise<void> {
  loading.value = true;
  needsRefresh.value = false;
  try {
    items.value = (props.admin ? await api.listAdminSecrets() : await api.listSecrets()).items;
    error.value = '';
  } catch {
    items.value = [];
    needsRefresh.value = true;
    error.value = 'Unable to load secrets. Refresh to try again.';
  } finally {
    loading.value = false;
  }
}

function submit(): void {
  if (saving.value || loading.value || needsRefresh.value) return;
  const secret = items.value.find((item) => item.id === editingId.value);
  if (secret) pending.value = { secret, action: 'Replace' };
  else if (!editingId.value) void applyChange();
}

async function applyChange(): Promise<void> {
  if (saving.value || loading.value || needsRefresh.value) return;
  saving.value = true;
  error.value = feedback.value = '';
  const request = pending.value;
  try {
    if (request?.action === 'Disable') {
      if (props.admin) await api.disableAdminSecret(request.secret.id);
      else await api.disableSecret(request.secret.id);
      feedback.value = 'Secret disabled.';
    } else if (request?.action === 'Delete') {
      if (props.admin) await api.deleteAdminSecret(request.secret.id);
      else await api.deleteSecret(request.secret.id);
      feedback.value = 'Secret deleted.';
    } else {
      const input = {
        name: name.value.trim(),
        value: value.value,
        tags: tags.value
          .split(',')
          .map((tag) => tag.trim())
          .filter(Boolean),
        expiresAt: expiration(),
      };
      if (input.tags.length > 20 || input.tags.some((tag) => tag.length > 40)) {
        error.value = 'Use up to 20 tags of 40 characters each.';
        return;
      }
      if (!editingId.value) await api.createSecret(input);
      else if (props.admin) await api.replaceAdminSecret(editingId.value, input);
      else await api.replaceSecret(editingId.value, input);
      feedback.value = editingId.value ? 'Secret replaced.' : 'Secret added.';
      resetForm();
    }
    emit('changed');
    await load();
  } catch {
    emit('changed');
    resetForm();
    items.value = [];
    needsRefresh.value = true;
    error.value = 'Change not confirmed. Refresh before retrying.';
  } finally {
    pending.value = undefined;
    saving.value = false;
  }
}

function isExpired(secret: SecretMetadataDto): boolean {
  return Boolean(secret.expiresAt && Date.parse(secret.expiresAt) <= Date.now());
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

onMounted(load);
</script>

<template>
  <section class="secret-panel" :style="{ colorScheme: resolvedTone }" aria-labelledby="secret-management-title">
    <header class="secret-heading secret-line">
      <h2 id="secret-management-title">{{ heading }}</h2>
      <button
        class="vb-btn vb-btn-secondary"
        :disabled="loading || saving || !!editingId"
        @click="
          feedback = '';
          load();
        "
      >
        Refresh
      </button>
    </header>
    <p class="secret-note">
      {{
        admin
          ? 'You can manage records for all owners. New secrets belong to your account.'
          : 'Only your records are listed here.'
      }}
      Personal secrets do not configure agent connections. Stored values are never displayed in the browser.
    </p>
    <p v-if="feedback" role="status">{{ feedback }}</p>
    <p v-if="error" class="vb-login-error" role="alert">{{ error }}</p>
    <form class="secret-form" @submit.prevent="submit">
      <h3>{{ editingId ? 'Replace a secret' : 'Add a secret' }}</h3>
      <p v-if="editingId">Replacement preserves the owner and disabled state.</p>
      <p v-else-if="drafting">Save or clear this draft before changing another secret.</p>
      <div class="secret-fields secret-management__fields">
        <label
          >Name<input ref="nameInput" v-model="name" :disabled="saving" required maxlength="120" autocomplete="off"
        /></label>
        <label
          >{{ editingId ? 'Replacement value' : 'Secret value' }}
          <input
            v-model="value"
            :disabled="saving"
            required
            type="password"
            maxlength="65536"
            autocomplete="new-password"
          />
        </label>
        <label
          >Tags (optional, comma-separated)<input v-model="tags" :disabled="saving" maxlength="850" autocomplete="off"
        /></label>
        <label
          >Expires (optional, local time)<input v-model="expiresAt" :disabled="saving" type="datetime-local"
        /></label>
      </div>
      <div class="secret-actions">
        <button class="vb-btn" :disabled="saving || loading || needsRefresh || !name.trim() || !value.trim()">
          {{ editingId ? 'Replace secret' : 'Add secret' }}
        </button>
        <button v-if="drafting" type="button" class="vb-btn vb-btn-secondary" :disabled="saving" @click="resetForm">
          {{ editingId ? 'Cancel' : 'Clear' }}
        </button>
      </div>
    </form>
    <p v-if="loading" role="status">Loading secrets…</p>
    <p v-else-if="!items.length && !error">No secrets stored.</p>
    <ul v-else-if="items.length" class="secret-list">
      <li v-for="secret in items" :key="secret.id" class="secret-line">
        <div>
          <strong>{{ secret.name }}</strong>
          <span class="secret-state" :class="{ 'is-inactive': !secret.enabled || isExpired(secret) }">{{
            !secret.enabled ? 'Disabled' : isExpired(secret) ? 'Expired' : 'Enabled'
          }}</span>
          <small v-if="admin">Owner: {{ secret.ownerIdentityId }}</small>
          <small
            >Updated {{ formatDate(secret.updatedAt) }} ·
            {{ secret.expiresAt ? `Expires ${formatDate(secret.expiresAt)}` : 'No expiration' }}</small
          >
          <small v-if="secret.tags.length">Tags: {{ secret.tags.join(', ') }}</small>
        </div>
        <div class="secret-actions" role="group" :aria-label="secret.name">
          <button class="vb-btn vb-btn-secondary" :disabled="saving || drafting" @click="edit(secret)">Replace</button>
          <button
            v-if="secret.enabled"
            class="vb-btn vb-btn-secondary"
            :disabled="saving || drafting"
            @click="pending = { secret, action: 'Disable' }"
          >
            Disable
          </button>
          <button
            class="vb-btn vb-btn-danger"
            :disabled="saving || drafting"
            @click="pending = { secret, action: 'Delete' }"
          >
            Delete
          </button>
        </div>
      </li>
    </ul>
    <ConfirmationDialog
      v-if="pending"
      :open="true"
      :title="`${pending.action} “${pending.secret.name}”?`"
      :message="
        pending.action === 'Delete'
          ? 'This permanently deletes the stored secret.'
          : pending.action === 'Disable'
            ? 'This secret will no longer be available for brokered use.'
            : 'The previous value will be overwritten.'
      "
      :confirm-label="pending.action"
      :pending="saving"
      @cancel="pending = undefined"
      @confirm="applyChange"
    />
  </section>
</template>
