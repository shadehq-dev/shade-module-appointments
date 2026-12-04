<script setup lang="ts">
/**
 * A contact's appointments on SHADE's People screen (SHADE decision 0002 point 24.5): the latest ones (when, where,
 * booked or cancelled), how many there are, and the way to the appointments. Read through the module's own route,
 * with the team member's rights (`appointments.read`).
 */
import type { ModuleContactPanelProps } from '@shadestack/module-sdk/shared'
import type { Appointment } from '../shared/schema'
import { APPOINTMENT_STATUS_TONES } from './appointment-status'

// Spelled out for the Vue compiler, which cannot follow the SDK's re-export; the annotation keeps it the SDK's shape.
const props: ModuleContactPanelProps = defineProps<{ contact: { readonly id: string, readonly email: string, readonly confirmedAt: string | null, readonly language: string | null, readonly accountId: string | null } }>()
const { t, locale } = useI18n()

interface ContactAppointments { count: number, items: { id: string, start: string, location: string | null, status: Appointment['status'] }[] }
const { data, status, error, refresh } = await useFetch<ContactAppointments>(() => `/api/packages/appointments/contacts/${props.contact.id}/appointments`, {
  default: () => ({ count: 0, items: [] })
})
const when = (iso: string) => new Date(iso).toLocaleString(locale.value, { dateStyle: 'medium', timeStyle: 'short' })
const items = computed(() => data.value.items.map(appointment => ({
  key: appointment.id,
  title: when(appointment.start),
  detail: appointment.location,
  status: { label: t(`appointments.contactPanel.${appointment.status}`), tone: APPOINTMENT_STATUS_TONES[appointment.status] }
})))
const more = computed(() => data.value.count - data.value.items.length)
</script>

<template>
  <ContactPanelList
    :items="items"
    :pending="status === 'pending'"
    :error="error"
    :empty="t('appointments.contactPanel.none')"
    :more="more > 0 ? t('appointments.contactPanel.more', more) : undefined"
    to="/plugins/appointments/appointments"
    :open="t('appointments.contactPanel.open')"
    data-testid="appointments-contact-appointments"
    @retry="refresh()"
  />
</template>
