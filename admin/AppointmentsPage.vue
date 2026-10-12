<script setup lang="ts">
/**
 * Admin page of the appointments plugin, at /plugins/appointments/appointments: the upcoming appointments (cancel
 * one: the visitor gets an email), and the opening hours visitors can book in (the scheduling service's editor).
 */
import type { CalendarSettings } from '../../../features/scheduling/shared/scheduling'
import type { Appointment } from '../shared/schema'

const { t, locale } = useI18n()
const can = useCan()
const toast = useToast()
const confirm = useConfirm()
useSeoMeta({ title: () => t('appointments.title') })

const tab = ref<'upcoming' | 'hours'>('upcoming')
const { data: appointments, refresh } = await useFetch<Appointment[]>('/api/plugins/appointments/appointments', { default: () => [] })
const { data: hours, refresh: refreshHours } = await useFetch<CalendarSettings>('/api/plugins/appointments/opening-hours')
const saving = ref(false)

const timeZone = computed(() => hours.value?.timeZone ?? 'Europe/Amsterdam')
const day = (iso: string) => new Intl.DateTimeFormat(locale.value, { timeZone: timeZone.value, weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(iso))
const time = (iso: string) => new Intl.DateTimeFormat(locale.value, { timeZone: timeZone.value, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso))

/** Appointments grouped per day, in order. */
const days = computed(() => {
  const groups = new Map<string, Appointment[]>()
  for (const appointment of appointments.value) groups.set(day(appointment.start), [...groups.get(day(appointment.start)) ?? [], appointment])
  return [...groups.entries()].map(([label, items]) => ({ label, items }))
})

async function cancel(appointment: Appointment) {
  const ok = await confirm({
    title: t('appointments.cancel.title', { name: appointment.name }),
    description: t('appointments.cancel.description', { when: `${day(appointment.start)} ${time(appointment.start)}` }),
    confirmLabel: t('appointments.cancel.confirm'),
    danger: true
  })
  if (!ok) return
  try {
    await $fetch(`/api/plugins/appointments/appointments/${appointment.id}/cancel`, { method: 'POST' })
    toast.add({ title: t('appointments.cancel.done'), color: 'success' })
    await refresh()
  } catch (error) {
    toast.add({ title: t('appointments.cancel.failed'), description: apiErrorMessage(error), color: 'error' })
  }
}

async function saveHours(settings: CalendarSettings) {
  saving.value = true
  try {
    await $fetch('/api/plugins/appointments/opening-hours', { method: 'PUT', body: settings })
    await refreshHours()
    toast.add({ title: t('appointments.hoursSaved'), color: 'success' })
  } catch (error) {
    toast.add({ title: t('appointments.hoursFailed'), description: apiErrorMessage(error), color: 'error' })
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <UDashboardPanel id="appointments">
    <template #header>
      <UDashboardNavbar :title="t('appointments.title')">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
      </UDashboardNavbar>
      <UDashboardToolbar>
        <UTabs
          v-model="tab"
          :items="[{ label: t('appointments.tabs.upcoming'), value: 'upcoming' }, { label: t('appointments.tabs.hours'), value: 'hours' }]"
          :content="false"
          size="sm"
        />
      </UDashboardToolbar>
    </template>

    <template #body>
      <div class="mx-auto flex w-full max-w-3xl flex-col gap-6">
        <template v-if="tab === 'upcoming'">
          <UEmpty v-if="!appointments.length" icon="i-lucide-calendar" :description="t('appointments.empty')" />
          <section v-for="group in days" :key="group.label" class="flex flex-col gap-2">
            <h2 class="font-semibold text-highlighted first-letter:uppercase">
              {{ group.label }}
            </h2>
            <ul class="flex flex-col divide-y divide-default rounded-md border border-default">
              <li
                v-for="appointment in group.items"
                :key="appointment.id"
                class="flex items-start gap-4 p-3"
                data-testid="appointment"
              >
                <span class="w-24 shrink-0 font-mono text-sm">{{ time(appointment.start) }}–{{ time(appointment.end) }}</span>
                <div class="flex flex-1 flex-col gap-0.5 text-sm">
                  <span class="font-medium text-highlighted">{{ appointment.name }}</span>
                  <a :href="`mailto:${appointment.email}`" class="text-primary">{{ appointment.email }}</a>
                  <span v-if="appointment.phone" class="text-muted">{{ appointment.phone }}</span>
                  <p v-if="appointment.note" class="whitespace-pre-wrap text-muted">
                    {{ appointment.note }}
                  </p>
                  <span v-if="appointment.consent" class="text-xs text-muted">
                    {{ t('appointments.consent', { text: appointment.consent.text, date: new Date(appointment.consent.at).toLocaleString() }) }}
                  </span>
                </div>
                <UButton
                  v-if="can('appointments.manage')"
                  :label="t('appointments.cancel.button')"
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  @click="cancel(appointment)"
                />
              </li>
            </ul>
          </section>
        </template>

        <template v-else-if="hours">
          <p class="text-sm text-muted">
            {{ t('appointments.hoursIntro') }}
          </p>
          <CalendarEditor
            :settings="hours"
            :saving="saving"
            :disabled="!can('appointments.manage')"
            @save="saveHours"
          />
        </template>
      </div>
    </template>
  </UDashboardPanel>
</template>
