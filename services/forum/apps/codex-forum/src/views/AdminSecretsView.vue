<script setup lang="ts">
import AgentConnections from '../components/AgentConnections.vue';
import SecretManagementPanel from '../components/SecretManagementPanel.vue';
</script>

<template>
  <div class="content-page secrets-admin">
    <AgentConnections />
    <SecretManagementPanel admin />
  </div>
</template>
