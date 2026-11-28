<script setup lang="ts">
type Section = 'redeem' | 'coupons' | 'templates' | 'clients' | 'statistics'
defineProps<{ active: Section }>()
defineEmits<{ select: [section: Section] }>()
const sections: { id: Section; label: string; path: string }[] = [
  {
    id: 'redeem',
    label: 'Применить',
    path: 'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M8 12l3 3 5-6',
  },
  {
    id: 'coupons',
    label: 'Купоны',
    path: 'M4 5h16v5a2 2 0 0 0 0 4v5H4v-5a2 2 0 0 0 0-4V5Zm5 0v14',
  },
  {
    id: 'templates',
    label: 'Шаблоны',
    path: 'M7 7h13v14H7V7Zm9 0V3H3v14h4m4-5h5m-5 4h5',
  },
  {
    id: 'clients',
    label: 'Клиенты',
    path: 'M12 8a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM3 20v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6m2 4a5 5 0 0 1 3 5',
  },
  {
    id: 'statistics',
    label: 'Статистика',
    path: 'M4 3v18h17M9 17v-5m5 5V8m5 9V4',
  },
]
</script>
<template>
  <nav class="cabinet-nav" aria-label="Разделы кабинета">
    <p class="navigation-caption">Рабочее пространство</p>
    <button
      v-for="item in sections"
      :key="item.id"
      type="button"
      :aria-pressed="active === item.id"
      @click="$emit('select', item.id)"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="item.path" /></svg>
      <span>{{ item.label }}</span>
    </button>
    <p class="navigation-help">От рекомендации<br />до нового клиента.</p>
  </nav>
</template>
