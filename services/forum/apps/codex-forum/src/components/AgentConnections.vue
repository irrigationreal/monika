<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';

import { useTheme } from '../composables/useTheme';
import { api } from '../lib/apiClient';
import ConfirmationDialog from './ConfirmationDialog.vue';

import type { ConnectionListDto } from '@irrigationreal/codex-forum-contracts';

import '../styles/secrets.css';

type Kind = ConnectionListDto['items'][number]['kind'];
const providers = {
  github: 'GitHub',
  forgejo: 'Forgejo',
  openpgp: 'OpenPGP signing',
  'ssh-ca': 'SSH user CA',
} satisfies Record<Kind, string>;
const { resolvedTone } = useTheme();
const state = ref<Awaited<ReturnType<typeof api.agentConnections>>>();
const rows = computed(() =>
  (Object.keys(providers) as Kind[]).map((kind) => ({
    kind,
    item: state.value?.available ? state.value.items.find((item) => item.kind === kind) : undefined,
  }))
);
const editor = ref<Kind>();
const identity = ref('');
const value = ref('');
const reading = ref(false);
const busy = ref(false);
const error = ref('');
const feedback = ref('');
const fileError = ref('');
const confirmation = ref<{ kind: Kind; remove: boolean; message: string }>();
const refreshButton = ref<HTMLButtonElement>();
const identityInput = ref<HTMLInputElement[]>([]);
let trigger: HTMLElement | null = null;

function close(): void {
  editor.value = undefined;
  identity.value = value.value = fileError.value = '';
  reading.value = false;
  const target = trigger;
  trigger = null;
  void nextTick(() => target?.focus());
}
function edit(kind: Kind, current: string | undefined, event: Event): void {
  feedback.value = '';
  trigger = event.currentTarget as HTMLElement;
  editor.value = kind;
  identity.value = current ?? '';
  void nextTick(() => identityInput.value[0]?.focus());
}
async function refresh(): Promise<void> {
  busy.value = true;
  error.value = '';
  try {
    state.value = await api.agentConnections();
  } catch {
    state.value = undefined;
    error.value = 'Could not load agent connections. Refresh to check their status.';
  } finally {
    busy.value = false;
  }
}
async function change(kind: Kind, remove = false): Promise<void> {
  if (busy.value || reading.value || (!remove && !value.value)) return;
  busy.value = true;
  feedback.value = '';
  try {
    if (remove) await api.removeAgentConnection(kind);
    else await api.setAgentConnection(kind, { identity: identity.value.trim(), value: value.value });
    feedback.value = `${providers[kind]} ${remove ? 'removed from the runtime' : 'saved'}.`;
  } catch {
    state.value = undefined;
    error.value = 'Change not confirmed. Refresh before retrying.';
  } finally {
    confirmation.value = undefined;
    close();
    busy.value = false;
  }
  if (state.value) await refresh();
  await nextTick();
  refreshButton.value?.focus();
}
async function readKey(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  value.value = fileError.value = '';
  reading.value = false;
  if (!file) return;
  if (!file.size || file.size > 131072) {
    fileError.value = 'Choose a nonempty key file up to 128 KiB.';
    return;
  }
  reading.value = true;
  try {
    const text = await file.text();
    if (!input.isConnected || input.files?.[0] !== file) return;
    if (
      !text.startsWith(
        editor.value === 'openpgp' ? '-----BEGIN PGP PRIVATE KEY BLOCK-----' : '-----BEGIN OPENSSH PRIVATE KEY-----'
      )
    ) {
      fileError.value = 'File format does not match this connection.';
    } else value.value = text;
  } catch {
    if (input.isConnected && input.files?.[0] === file) fileError.value = 'Could not read this file.';
  } finally {
    if (input.isConnected && input.files?.[0] === file) reading.value = false;
  }
}
onMounted(refresh);
</script>

<template>
  <section class="secret-panel" :style="{ colorScheme: resolvedTone }" aria-labelledby="connections-title">
    <header class="secret-line secret-heading">
      <h2 id="connections-title">Agent connections</h2>
      <button
        ref="refreshButton"
        class="vb-btn vb-btn-secondary"
        :disabled="busy || !!editor"
        @click="
          feedback = '';
          refresh();
        "
      >
        Refresh
      </button>
    </header>
    <p class="secret-note">
      All trusted runtime sessions can use these connections. Saving a credential does not verify it with the provider.
    </p>
    <p v-if="feedback" role="status">{{ feedback }}</p>
    <p v-if="error" class="vb-login-error" role="alert">{{ error }}</p>
    <p v-else-if="!state" role="status">Loading connections…</p>
    <p v-else-if="!state.available">
      Agent connections require credentiald. Personal secrets are still managed separately.
    </p>
    <template v-else>
      <ul class="secret-list">
        <li v-for="{ kind, item } in rows" :key="kind">
          <div class="secret-line">
            <div>
              <strong>{{ providers[kind] }}</strong>
              <template v-if="item">
                <code>{{ item.identity }}</code>
                <small>Updated {{ new Date(item.updatedAt).toLocaleString() }}</small>
              </template>
              <small v-else>Not configured</small>
            </div>
            <div class="secret-actions">
              <button
                class="vb-btn"
                :class="{ 'vb-btn-secondary': item }"
                :disabled="busy || !!editor"
                :aria-label="`${item ? 'Replace' : 'Connect'} ${providers[kind]}`"
                @click="edit(kind, item?.identity, $event)"
              >
                {{ item ? 'Replace' : 'Connect' }}
              </button>
              <button
                v-if="item"
                class="vb-btn vb-btn-danger"
                :disabled="busy || !!editor"
                :aria-label="`Remove ${providers[kind]}`"
                @click="
                  confirmation = {
                    kind,
                    remove: true,
                    message: `Remove ${item.identity} from the runtime? This does not revoke the credential at the provider or invalidate issued certificates.`,
                  }
                "
              >
                Remove
              </button>
            </div>
          </div>
          <form
            v-if="editor === kind"
            class="secret-form"
            @submit.prevent="
              item
                ? (confirmation = {
                    kind,
                    remove: false,
                    message: `Replace ${item.identity} with the new credential for ${identity}? This affects every trusted session.`,
                  })
                : change(kind)
            "
          >
            <h3>{{ item ? 'Replace' : 'Connect' }} {{ providers[kind] }}</h3>
            <div class="secret-fields">
              <label
                >{{
                  kind === 'openpgp'
                    ? 'Full signing subkey fingerprint'
                    : kind === 'ssh-ca'
                      ? 'Fixed SSH principal'
                      : 'Account login'
                }}
                <input
                  ref="identityInput"
                  v-model.trim="identity"
                  required
                  :disabled="busy"
                  maxlength="64"
                  :pattern="kind === 'openpgp' ? '[A-Fa-f0-9]{40}' : undefined"
                  autocomplete="off"
                />
              </label>
              <label v-if="kind === 'github' || kind === 'forgejo'"
                >Access token
                <input
                  v-model.trim="value"
                  type="password"
                  maxlength="131072"
                  :disabled="busy"
                  required
                  autocomplete="new-password"
                />
              </label>
              <label v-else
                >Private key file (up to 128 KiB)
                <input type="file" required :disabled="busy" @change="readKey" />
              </label>
            </div>
            <p v-if="kind === 'openpgp'">
              Use an unencrypted ASCII-armored signing subkey export. Never upload the primary secret key.
            </p>
            <p v-else-if="kind === 'ssh-ca'">
              Use a dedicated unencrypted OpenSSH user CA, not a login key. Hosts must trust this CA and principal.
            </p>
            <p v-else>Use a minimally scoped token for this account. The saved token cannot be displayed.</p>
            <p v-if="fileError" class="vb-login-error" role="alert">{{ fileError }}</p>
            <div class="secret-actions">
              <button class="vb-btn" :disabled="busy || reading || !value || !identity">
                {{ busy ? 'Saving…' : reading ? 'Reading…' : 'Save connection' }}
              </button>
              <button type="button" class="vb-btn vb-btn-secondary" :disabled="busy" @click="close">Cancel</button>
            </div>
          </form>
        </li>
      </ul>
      <details class="secret-activity">
        <summary>Recent requests ({{ state.history.length }})</summary>
        <p>Requests do not prove provider success. Times are local.</p>
        <ul class="secret-list">
          <li v-for="(event, i) in state.history" :key="i" class="secret-line">
            <span>{{ event.id.replace('connection:', '') }} · {{ event.operation }}</span>
            <time :datetime="event.at">{{ new Date(event.at).toLocaleString() }}</time>
          </li>
        </ul>
      </details>
    </template>
    <ConfirmationDialog
      v-if="confirmation"
      :open="true"
      :title="`${confirmation.remove ? 'Remove' : 'Replace'} ${providers[confirmation.kind]}?`"
      :message="confirmation.message"
      :confirm-label="confirmation.remove ? 'Remove' : 'Replace'"
      :pending="busy"
      @cancel="confirmation = undefined"
      @confirm="change(confirmation.kind, confirmation.remove)"
    />
  </section>
</template>
