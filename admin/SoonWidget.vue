<script setup lang="ts">
/**
 * Appointments coming up on the dashboard (decision 0009 point 22): the confirmed ones from now until the end of tomorrow (in
 * the site's time zone), the same count as the sidebar's badge, and the way to the appointments.
 */
const { t } = useI18n()

const { data, status, error, refresh } = await useFetch<{ count: number }>('/api/plugins/appointments/appointments/soon-count', {
  default: () => ({ count: 0 })
})
</script>

<template>
  <div class="flex flex-col gap-3 text-sm" data-testid="appointments-soon-widget">
    <ListError v-if="error" :error="error" @retry="refresh()" />
    <USkeleton v-else-if="status === 'pending'" class="h-10 w-full" />
    <template v-else>
      <p v-if="data.count > 0" class="flex items-baseline gap-2">
        <span class="text-3xl font-semibold text-highlighted">{{ data.count }}</span>
        <span class="text-muted">{{ t('appointments.widgets.soonCount', data.count) }}</span>
      </p>
      <p v-else class="text-muted">
        {{ t('appointments.widgets.soonEmpty') }}
      </p>
    </template>
    <div>
      <UButton
        size="sm"
        color="neutral"
        variant="ghost"
        to="/plugins/appointments/appointments"
        :label="t('appointments.widgets.soonOpen')"
      />
    </div>
  </div>
</template>
