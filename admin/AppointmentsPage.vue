<script setup lang="ts">
/**
 * Admin page of the appointments plugin, at /plugins/appointments/appointments: the appointments from today on (cancel
 * one: the visitor gets an email; *Show canceled* lists those too), the opening hours visitors can book in (SHADE's
 * opening-hours field: the business's, or a location's own) with how they are booked (length, places, buffer, notice,
 * how far ahead), and the business's locations: visitors choose one when booking, and staff and managers
 * of a location see its appointments on the site (SHADE decision 0011; give them their group on the visitor's screen).
 * Times are in the site's time zone.
 */
import '../shared/actions'
import type { Appointment, BookingRules, Location, OpeningHours } from '../shared/schema'

const { t, locale } = useI18n()
const can = useCan()
const toast = useToast()
const confirm = useConfirm()
useSeoMeta({ title: () => t('appointments.title') })

const tab = ref<'upcoming' | 'hours' | 'locations'>('upcoming')
const showCanceled = ref(false)
const { data: appointments, refresh, error: appointmentsError } = await useFetch<Appointment[]>('/api/plugins/appointments/appointments', { query: computed(() => (showCanceled.value ? { all: 'true' } : {})), default: () => [] })
/** Whose opening hours the tab shows: the business's (''), or a location's. */
const hoursOf = ref('')
const { data: hours, refresh: refreshHours, error: hoursError } = await useFetch<OpeningHours>('/api/plugins/appointments/opening-hours', { query: computed(() => (hoursOf.value ? { locationId: hoursOf.value } : {})) })
/** The tab's copy of what it edits: changed here, sent on save. */
const draft = ref<Pick<OpeningHours, 'rules' | 'booking'> | null>(null)
watch(hours, (value) => {
  // A plain copy (JSON, as the API sent it): edits stay here until saved.
  draft.value = value ? JSON.parse(JSON.stringify({ rules: value.rules, booking: value.booking })) as Pick<OpeningHours, 'rules' | 'booking'> : null
}, { immediate: true })
const bookingFields: { name: keyof BookingRules, min: number, max: number, step?: number, help?: boolean }[] = [
  { name: 'slotMinutes', min: 5, max: 480, step: 5, help: true },
  { name: 'capacity', min: 1, max: 100, help: true },
  { name: 'bufferMinutes', min: 0, max: 240, step: 5, help: true },
  { name: 'noticeMinutes', min: 0, max: 43200, step: 30, help: true },
  { name: 'daysAhead', min: 1, max: 365 }
]
const saving = ref(false)
/** Someone else saved the opening hours since they were loaded: saving waits for a reload (the concurrency pass). */
const hoursChanged = ref(false)
const { data: locations, refresh: refreshLocations, error: locationsError } = await useFetch<Location[]>('/api/plugins/appointments/locations', { default: () => [] })
const newLocation = ref('')

async function addLocation() {
  const name = newLocation.value.trim()
  if (!name) return
  try {
    await $fetch('/api/plugins/appointments/locations', { method: 'POST', body: { name } })
    newLocation.value = ''
    await refreshLocations()
    toast.add({ title: t('appointments.locations.added'), color: 'success' })
  } catch (error) {
    toast.add({ title: t('appointments.locations.failed'), description: apiErrorMessage(error), color: 'error' })
  }
}

async function removeLocation(location: Location) {
  const ok = await confirm({
    title: t('appointments.locations.removeTitle', { name: location.name }),
    description: t('appointments.locations.removeDescription'),
    confirmLabel: t('appointments.locations.remove'),
    danger: true
  })
  if (!ok) return
  try {
    await $fetch(`/api/plugins/appointments/locations/${location.id}`, { method: 'DELETE' })
    await refreshLocations()
    toast.add({ title: t('appointments.locations.removed'), color: 'success' })
  } catch (error) {
    toast.add({ title: t('appointments.locations.failed'), description: apiErrorMessage(error), color: 'error' })
  }
}

const timeZone = computed(() => hours.value?.timeZone ?? 'Europe/Amsterdam')
// The admin's names reach a package's script, not its template (shade-plugin build): through a binding here.
const dateTime = (value: string) => formatDate(value)
const day = (iso: string) => new Intl.DateTimeFormat(locale.value, { timeZone: timeZone.value, weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(iso))
const time = (iso: string) => new Intl.DateTimeFormat(locale.value, { timeZone: timeZone.value, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso))

/** Appointments grouped per day, in order. */
const days = computed(() => {
  const groups = new Map<string, Appointment[]>()
  for (const appointment of appointments.value) groups.set(day(appointment.start), [...groups.get(day(appointment.start)) ?? [], appointment])
  return [...groups.entries()].map(([label, items]) => ({ label, items }))
})

// One that has started can't be canceled (the server refuses): today's list still shows this morning's.
const started = (appointment: Appointment) => Date.parse(appointment.start) <= Date.now()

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

async function saveHours() {
  if (hoursChanged.value || !draft.value || !hours.value) return
  saving.value = true
  try {
    // With when each half was loaded: hours someone else saved since are not overwritten.
    await $fetch('/api/plugins/appointments/opening-hours', {
      method: 'PUT',
      query: hoursOf.value ? { locationId: hoursOf.value } : {},
      body: { rules: { ...draft.value.rules, baseUpdatedAt: hours.value.rulesUpdatedAt }, booking: { ...draft.value.booking, baseUpdatedAt: hours.value.bookingUpdatedAt } }
    })
    await refreshHours()
    toast.add({ title: t('appointments.hoursSaved'), color: 'success' })
  } catch (error) {
    const api = apiErrorOf(error)
    // SHADE's own (the opening hours) or this plugin's (the booking rules).
    if (api?.code === 'CONFLICT' && (api.key === 'common.errors.changedMeanwhile' || api.key === 'appointments.errors.changedMeanwhile')) {
      hoursChanged.value = true
      return
    }
    // Say what is wrong (overlapping periods, a period that ends before it starts), not just "Invalid input".
    toast.add({ title: t('appointments.hoursFailed'), description: apiFormErrors(error)[0]?.message ?? apiErrorMessage(error), color: 'error' })
  } finally {
    saving.value = false
  }
}

/** Loads the opening hours as saved now; the changes made here go. */
async function reloadHours() {
  await refreshHours()
  hoursChanged.value = false
}

/** The location shown follows the business's opening hours again. */
async function useBusinessHours() {
  try {
    await $fetch('/api/plugins/appointments/opening-hours', { method: 'DELETE', query: { locationId: hoursOf.value } })
    await refreshHours()
    toast.add({ title: t('appointments.hoursSaved'), color: 'success' })
  } catch (error) {
    toast.add({ title: t('appointments.hoursFailed'), description: apiErrorMessage(error), color: 'error' })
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
          :items="[{ label: t('appointments.tabs.upcoming'), value: 'upcoming' }, { label: t('appointments.tabs.hours'), value: 'hours' }, { label: t('appointments.tabs.locations'), value: 'locations' }]"
          :content="false"
          size="sm"
        />
      </UDashboardToolbar>
    </template>

    <template #body>
      <div class="mx-auto flex w-full max-w-3xl flex-col gap-6">
        <template v-if="tab === 'upcoming'">
          <USwitch v-model="showCanceled" :label="t('appointments.showCanceled')" />
          <ListError v-if="appointmentsError" :error="appointmentsError" @retry="refresh()" />
          <UEmpty v-else-if="!appointments.length" icon="i-lucide-calendar" :description="t('appointments.empty')" />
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
                  <span class="flex items-center gap-2 font-medium text-highlighted">
                    {{ appointment.name }}
                    <UBadge
                      v-if="appointment.status === 'canceled'"
                      :label="t('appointments.canceled')"
                      color="neutral"
                      variant="subtle"
                      size="sm"
                    />
                  </span>
                  <span v-if="appointment.location" class="text-muted">{{ appointment.location.name }}</span>
                  <a :href="`mailto:${appointment.email}`" class="text-primary">{{ appointment.email }}</a>
                  <span v-if="appointment.phone" class="text-muted">{{ appointment.phone }}</span>
                  <p v-if="appointment.note" class="whitespace-pre-wrap text-muted">
                    {{ appointment.note }}
                  </p>
                  <span v-if="appointment.consent" class="text-xs text-muted">
                    {{ t('appointments.consent', { text: appointment.consent.text, date: dateTime(appointment.consent.at) }) }}
                  </span>
                </div>
                <UButton
                  v-if="can('appointments.manage') && appointment.status !== 'canceled' && !started(appointment)"
                  :label="t('appointments.cancel.button')"
                  :aria-label="t('appointments.cancel.buttonLabel', { name: appointment.name, when: `${day(appointment.start)} ${time(appointment.start)}` })"
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  @click="cancel(appointment)"
                />
              </li>
            </ul>
          </section>
        </template>

        <template v-else-if="tab === 'locations'">
          <p class="text-sm text-muted">
            {{ t('appointments.locations.intro') }}
          </p>
          <ListError v-if="locationsError" :error="locationsError" @retry="refreshLocations()" />
          <UEmpty v-else-if="!locations.length" icon="i-lucide-map-pin" :description="t('appointments.locations.empty')" />
          <ul v-else class="flex flex-col divide-y divide-default rounded-md border border-default">
            <li v-for="location in locations" :key="location.id" class="flex items-center justify-between gap-4 p-3" data-testid="appointment-location">
              <span class="font-medium text-highlighted">{{ location.name }}</span>
              <UButton
                v-if="can('appointments.manage')"
                :label="t('appointments.locations.remove')"
                :aria-label="t('appointments.locations.removeLabel', { name: location.name })"
                color="neutral"
                variant="ghost"
                size="sm"
                @click="removeLocation(location)"
              />
            </li>
          </ul>
          <form v-if="can('appointments.manage')" class="flex items-end gap-2" @submit.prevent="addLocation">
            <UFormField :label="t('appointments.locations.name')" class="flex-1">
              <UInput v-model="newLocation" :maxlength="120" class="w-full" />
            </UFormField>
            <UButton type="submit" :label="t('appointments.locations.add')" :disabled="!newLocation.trim()" />
          </form>
        </template>

        <ListError v-else-if="hoursError" :error="hoursError" @retry="refreshHours()" />

        <template v-else-if="hours">
          <p class="text-sm text-muted">
            {{ t('appointments.hoursIntro') }}
          </p>
          <UAlert
            v-if="hoursChanged"
            color="warning"
            variant="subtle"
            icon="i-lucide-triangle-alert"
            role="alert"
            :title="t('appointments.hoursChanged.title')"
            :description="t('appointments.hoursChanged.description')"
            :actions="[{ label: t('appointments.hoursChanged.reload'), color: 'warning', variant: 'solid', onClick: reloadHours }]"
            data-testid="appointments-hours-changed"
          />
          <div v-if="locations.length" class="flex flex-wrap items-end gap-2">
            <UFormField :label="t('appointments.hoursOf')">
              <USelect
                v-model="hoursOf"
                :items="[{ label: t('appointments.hoursOfBusiness'), value: '' }, ...locations.map(location => ({ label: location.name, value: location.id }))]"
                data-testid="appointments-hours-of"
              />
            </UFormField>
            <UButton
              v-if="hoursOf && hours.own && can('appointments.manage')"
              :label="t('appointments.useBusinessHours')"
              color="neutral"
              variant="outline"
              @click="useBusinessHours"
            />
          </div>
          <p v-if="hoursOf && !hours.own" class="text-sm text-muted" data-testid="appointments-hours-follows">
            {{ t('appointments.hoursFollow') }}
          </p>
          <template v-if="draft">
            <OpeningHoursField
              v-model="draft.rules"
              :time-zone="hours.timeZone"
              :disabled="!can('appointments.manage') || hoursChanged"
            />
            <fieldset :disabled="!can('appointments.manage') || hoursChanged" class="grid gap-4 sm:grid-cols-2" data-testid="appointments-booking-rules">
              <legend class="mb-2 font-medium text-highlighted">
                {{ t('appointments.booking.title') }}
              </legend>
              <UFormField
                v-for="field in bookingFields"
                :key="field.name"
                :label="t(`appointments.booking.${field.name}`)"
                :help="field.help ? t(`appointments.booking.${field.name}Help`) : undefined"
              >
                <UInputNumber
                  v-model="draft.booking[field.name]"
                  :min="field.min"
                  :max="field.max"
                  :step="field.step ?? 1"
                />
              </UFormField>
            </fieldset>
            <UButton
              :label="t('appointments.saveHours')"
              class="w-fit"
              :loading="saving"
              :disabled="!can('appointments.manage') || hoursChanged"
              @click="saveHours"
            />
          </template>
        </template>
      </div>
    </template>
  </UDashboardPanel>
</template>
