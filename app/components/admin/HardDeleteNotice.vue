<script setup lang="ts">
/**
 * One line telling the reader that delete is closed for now, and what to do
 * instead. The texts live in app/utils/hardDelete.ts.
 */
import { HARD_DELETE_NOTICES } from '~/utils/hardDelete'

defineProps<{ resource: keyof typeof HARD_DELETE_NOTICES }>()
</script>

<template>
  <p class="hard-delete-notice" role="note">ℹ️ {{ HARD_DELETE_NOTICES[resource] }}</p>
</template>

<style scoped>
.hard-delete-notice {
  margin: 0;
  font-size: 0.85rem;
  color: var(--color-text-secondary);
}
</style>
