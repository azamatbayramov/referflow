<script setup lang="ts">
defineProps<{
  title: string
  description: string
  kind?: 'coupon' | 'client' | 'template'
}>()
</script>

<template>
  <div class="workspace-empty">
    <div class="empty-state-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24">
        <template v-if="kind === 'client'">
          <circle cx="12" cy="8" r="3" />
          <path d="M5 21v-2a7 7 0 0 1 14 0v2" />
        </template>
        <template v-else-if="kind === 'template'">
          <rect x="7" y="7" width="13" height="14" rx="2" />
          <path d="M16 7V3H3v14h4m4-5h5m-5 4h5" />
        </template>
        <template v-else>
          <path d="M4 5h16v5a2 2 0 0 0 0 4v5H4v-5a2 2 0 0 0 0-4V5Z" />
          <path d="M9 5v14" stroke-dasharray="2 3" />
        </template>
      </svg>
    </div>
    <h3>{{ title }}</h3>
    <p>{{ description }}</p>
  </div>
</template>
