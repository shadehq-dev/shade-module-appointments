<script setup lang="ts">
/**
 * A contact's appointments on SHADE's People screen (SHADE decision 0053 point 6.5): the latest ones (when, where,
 * booked or cancelled), how many there are, and the way to the appointments. Read through the plugin's own route,
 * with the team member's rights (`appointments.read`).
 */
import type { PluginContactPanelProps } from '@shadestack/plugin-sdk/shared'
import type { Appointment } from '../shared/schema'

// Spelled out for the Vue compiler, which cannot follow the SDK's re-export; the annotation keeps it the SDK's shape.
const props: PluginContactPanelProps = defineProps<{ contact: { readonly id: string, readonly email: string, readonly confirmedAt: string | null, readonly language: string | null, readonly accountId: string | null } }>()
const { t, locale } = useI18n()

interface ContactAppointments { count: number, items: { id: string, start: string, location: string | null, status: Appointment['status'] }[] }
const { data, status, error, refresh } = await useFetch<ContactAppointments>(() => `/api/plugins/appointments/contacts/${props.contact.id}/appointments`, {
  default: () => ({ count: 0, items: [] })
})
const more = computed(() => data.value.count - data.value.items.length)
const when = (iso: string) => new Date(iso).toLocaleString(locale.value, { dateStyle: 'medium', timeStyle: 'short' })
</script>

<template>
  <div class="flex flex-col gap-3 text-sm" data-testid="appointments-contact-appointments">
    <ListError v-if="error" :error="error" @retry="refresh()" />
    <USkeleton v-else-if="status === 'pending'" class="h-16 w-full" />
    <template v-else>
      <p v-if="!data.items.length" class="text-muted">
        {{ t('appointments.contactPanel.none') }}
      </p>
      <ul v-else class="flex flex-col divide-y divide-default">
        <li v-for="appointment in data.items" :key="appointment.id" class="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2">
          <span class="font-medium text-highlighted">{{ when(appointment.start) }}</span>
          <span v-if="appointment.location" class="min-w-0 flex-1 text-muted">{{ appointment.location }}</span>
          <UBadge variant="subtle" :color="appointment.status === 'canceled' ? 'neutral' : 'success'" class="ms-auto">
            {{ t(`appointments.contactPanel.${appointment.status === 'canceled' ? 'canceled' : 'confirmed'}`) }}
          </UBadge>
        </li>
      </ul>
      <p v-if="more > 0" class="text-muted">
        {{ t('appointments.contactPanel.more', more) }}
      </p>
    </template>
    <div>
      <UButton
        size="sm"
        color="primary"
        variant="link"
        trailing-icon="i-lucide-arrow-right"
        class="px-0"
        to="/plugins/appointments/appointments"
        :label="t('appointments.contactPanel.open')"
      />
    </div>
  </div>
</template>
