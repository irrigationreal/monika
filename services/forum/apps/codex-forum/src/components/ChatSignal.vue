<script setup lang="ts">
defineProps<{ sending: boolean }>();
</script>

<template>
  <div class="chat-start" :class="{ sending }">
    <svg viewBox="-128 -36 256 72" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round">
      <path class="core" d="M0 -13 10 0 0 13 -10 0Z M0 -4 3 0 0 4 -3 0Z" />
      <g v-for="side in [-1, 1]" :key="side" :transform="`scale(${side} ${side})`">
        <path class="guides" d="M0 21v9 M16 17h5v-5 M34 9h17l6 6h13 M88 -4v8 M96 -2v4 M117 0h5" />
        <path class="trace" d="M15 0h12l8 -8h25l8 8h40" />
        <path class="pulse" pathLength="100" d="M15 0h12l8 -8h25l8 8h40" />
      </g>
    </svg>
    <span>Choose a workspace or let your message suggest one.</span>
  </div>
</template>

<style scoped>
svg {
  width: min(256px, 55vw);
  color: var(--brand-primary);
}
.core,
.trace {
  opacity: 0.22;
  stroke-width: 1.5;
}
.guides {
  opacity: 0.15;
}
.pulse {
  opacity: 0;
  stroke-width: 2;
  stroke-dasharray: 16 100;
}
.sending {
  opacity: 0;
}
@media (prefers-reduced-motion: no-preference) {
  .sending {
    animation: dissolve 450ms ease-out;
  }
  .sending .core {
    animation: ignite 240ms ease-out;
  }
  .sending .pulse {
    animation: transmit 240ms 70ms linear;
  }
}
@keyframes dissolve {
  0%,
  45% {
    opacity: 1;
  }
  100% {
    opacity: 0;
  }
}
@keyframes ignite {
  30% {
    opacity: 0.85;
  }
}
@keyframes transmit {
  from {
    opacity: 0.8;
    stroke-dashoffset: 16;
  }
  to {
    opacity: 0.8;
    stroke-dashoffset: -100;
  }
}
</style>
