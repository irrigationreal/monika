<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api } from '../lib/apiClient';

const state = ref<Awaited<ReturnType<typeof api.agentConnections>>>();
const kind = ref('github');
const identity = ref('');
const value = ref('');
const error = ref('');
const busy = ref(false);
async function refresh(): Promise<void> {
  try { state.value = await api.agentConnections(); }
  catch { error.value = 'Could not load agent connections.'; }
}
async function change(remove?: string): Promise<void> {
  if (busy.value || !window.confirm(remove ? `Revoke ${remove}?` : `Set or replace ${kind.value} for the trusted agent runtime?`)) return;
  busy.value = true;
  error.value = '';
  try {
    if (remove) await api.removeAgentConnection(remove);
    else await api.setAgentConnection(kind.value, { identity: identity.value, value: value.value });
    identity.value = '';
    await refresh();
  } catch { error.value = 'Could not confirm the change. Refresh before retrying.'; }
  finally { value.value = ''; busy.value = false; }
}
async function readKey(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  value.value = "";
  const file = input.files?.[0];
  if (file && file.size <= 131072) {
    const text = await file.text();
    if (input.isConnected && input.files?.[0] === file) value.value = text;
  }
}
onMounted(refresh);
</script>
<template>
  <p v-if="error" role="alert">{{ error }}</p>
  <section v-if="state?.available" class="agent-connections">
    <h2>Agent connections</h2>
    <p>All trusted runtime sessions can use these connections. Personal secrets below are separate.</p>
    <p v-for="item in state.items" :key="item.kind">
      <strong>{{ item.kind }}</strong> · {{ item.identity }} · {{ item.updatedAt }}
      <button class="vb-small-btn" :disabled="busy" @click="change(item.kind)">Revoke</button>
    </p>
    <form @submit.prevent="change()">
      <label>Connection <select v-model="kind" @change="identity = ''; value = ''">
        <option value="github">GitHub</option><option value="forgejo">Forgejo</option>
        <option value="openpgp">OpenPGP signing subkey</option><option value="ssh-ca">SSH user CA</option>
      </select></label>
      <label>{{ kind === 'openpgp' ? 'Full signing subkey fingerprint' : kind === 'ssh-ca' ? 'Fixed SSH principal' : 'Account login' }}
        <input v-model="identity" required maxlength="64" autocomplete="off" />
      </label>
      <label v-if="kind === 'github' || kind === 'forgejo'">Access token <input v-model="value" type="password" required autocomplete="new-password" /></label>
      <label v-else>Private key file (unencrypted, dedicated to this service)
        <input :key="kind" type="file" required @change="readKey" />
      </label>
      <button class="vb-btn" :disabled="busy || !value">Save connection</button>
    </form>
    <details><summary>Recent activity (UTC)</summary>
      <p v-for="(event,i) in state.history" :key="i">{{ event.at }} · {{ event.id }} · {{ event.operation }}</p>
    </details>
  </section>
</template>
<style scoped>
.agent-connections { padding: 1rem; border: 1px solid var(--border-muted); margin-bottom: 1rem; overflow-wrap: anywhere; }
form { display: flex; flex-wrap: wrap; gap: .75rem; align-items: end; margin: 1rem 0; }
label { display: grid; gap: .25rem; }
input, select { padding: .4rem; max-width: 100%; }
</style>
