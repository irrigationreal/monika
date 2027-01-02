<script setup lang="ts">
import { ref } from 'vue';

import AgentConnections from '../components/AgentConnections.vue';
import SecretGrants from '../components/SecretGrants.vue';
import SecretManagementPanel from '../components/SecretManagementPanel.vue';

const secretRevision = ref(0);
</script>

<template>
  <div class="content-page secrets-admin">
    <AgentConnections />
    <SecretGrants :revision="secretRevision" />
    <SecretManagementPanel admin @changed="secretRevision++" />
  </div>
</template>
