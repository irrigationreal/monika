<script setup lang="ts">
import AgentConnections from '../components/AgentConnections.vue';
import SecretManagementPanel from '../components/SecretManagementPanel.vue';
</script>

<template>
  <main class="vb-admin-content">
    <AgentConnections />
    <SecretManagementPanel admin />
  </main>
</template>
