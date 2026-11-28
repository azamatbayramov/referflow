<script setup lang="ts">
defineProps<{ message: string }>()
defineEmits<{ retry: [] }>()
</script>
<template>
  <div class="load-failure">
    <div>
      <h3>Не удалось загрузить данные</h3>
      <p role="alert">{{ message }}</p>
      <p class="muted">
        Это не значит, что список пуст. Повторите запрос с теми же фильтрами.
      </p>
    </div>
    <button class="secondary" type="button" @click="$emit('retry')">
      Повторить загрузку
    </button>
  </div>
</template>
