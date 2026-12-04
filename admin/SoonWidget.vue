<script setup lang="ts">
/**
 * Appointments coming up on the dashboard (decision 0012 point 22): the confirmed ones from now until the end of tomorrow (in
 * the site's time zone), the same count as the sidebar's badge, the first few of them (when, who, where), and the way to
 * the appointments.
 */
const { t, locale } = useI18n()

interface Soon { count: number, timeZone: string, items: { id: string, start: string, name: string, location: string | null }[] }
const { data, status, error, refresh } = await useFetch<Soon>('/api/packages/appointments/appointments/soon', {
  default: () => ({ count: 0, timeZone: 'Europe/Amsterdam', items: [] })
})

/** Today's or tomorrow's date in the site's time zone, and an appointment's time there. */
const dateIn = (date: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: data.value.timeZone }).format(date)
const time = (iso: string) => new Intl.DateTimeFormat(locale.value, { timeZone: data.value.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso))
const day = (iso: string) => (dateIn(new Date(iso)) === dateIn(new Date()) ? t('appointments.widgets.today') : t('appointments.widgets.tomorrow'))
const more = computed(() => data.value.count - data.value.items.length)
</script>

<template>
  <div class="flex flex-1 flex-col gap-3 text-sm" data-testid="appointments-soon-widget">
    <ListError v-if="error" :error="error" @retry="refresh()" />
    <USkeleton v-else-if="status === 'pending'" class="h-24 w-full" />
    <template v-else>
      <p v-if="data.count > 0" class="flex items-baseline gap-2">
        <span class="text-3xl font-semibold text-highlighted tabular-nums">{{ data.count }}</span>
        <span class="text-muted">{{ t('appointments.widgets.soonCount', data.count) }}</span>
      </p>
      <p v-else class="text-muted">
        {{ t('appointments.widgets.soonEmpty') }}
      </p>
      <ul v-if="data.items.length" class="flex flex-col divide-y divide-default" data-testid="appointments-soon-list">
        <li v-for="item in data.items" :key="item.id" class="flex items-baseline gap-3 py-2">
          <span class="w-32 shrink-0 whitespace-nowrap text-muted tabular-nums">{{ day(item.start) }} {{ time(item.start) }}</span>
          <span class="min-w-0 flex-1 truncate font-medium text-highlighted">{{ item.name }}</span>
          <span v-if="item.location" class="max-w-[40%] truncate text-muted">{{ item.location }}</span>
        </li>
      </ul>
      <p v-if="more > 0" class="text-muted">
        {{ t('appointments.widgets.soonMore', more) }}
      </p>
    </template>
    <div class="mt-auto">
      <UButton
        size="sm"
        color="primary"
        variant="link"
        trailing-icon="i-lucide-arrow-right"
        class="px-0"
        to="/plugins/appointments/appointments"
        :label="t('appointments.widgets.soonOpen')"
      />
    </div>
  </div>
</template>
