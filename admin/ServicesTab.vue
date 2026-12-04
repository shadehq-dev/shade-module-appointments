<script setup lang="ts">
import { formatMoney, parseMoney } from '@shadestack/module-sdk/shared'
import type { Service } from '../shared/schema'

/**
 * The Services tab of the Appointments page (batch BK1): what visitors book, each with its own length and, when the
 * business shows one, its price (VAT included, in euros). Visitors choose one first, in this order, and the free times
 * follow its length. Removing one that bookings name archives it: gone from the site, kept on its bookings, and it can
 * be put back. Without services, every appointment takes the slot length of the opening hours.
 */
const API = '/api/packages/appointments/services'
const SERVICE_CURRENCY = 'EUR'
const { t, locale } = useI18n()
const can = useCan()
const toast = useToast()
const confirm = useConfirm()

const { data: services, refresh, error } = await useFetch<Service[]>(API, { default: () => [] })
const offered = computed(() => services.value.filter(service => !service.archived))
const archived = computed(() => services.value.filter(service => service.archived))

/** The form: a new service (no `id`) or the one being changed. The price as typed (`17,50`); empty: none shown. */
interface Draft { id?: string, name: string, description: string, minutes: number, price: string }
const blank = (): Draft => ({ name: '', description: '', minutes: 30, price: '' })
const draft = ref<Draft>(blank())
const saving = ref(false)

const priceOf = (service: Pick<Service, 'price'>) => service.price ? formatMoney(service.price, locale.value) : t('appointments.services.noPrice')
/** The price as typed, as money: null when left empty, undefined when it can't be read. */
const typedPrice = computed(() => draft.value.price.trim() ? parseMoney(draft.value.price, SERVICE_CURRENCY, locale.value) ?? undefined : null)
const valid = computed(() => !!draft.value.name.trim() && draft.value.minutes >= 5 && draft.value.minutes <= 480 && draft.value.minutes % 5 === 0 && typedPrice.value !== undefined)

function edit(service: Service) {
  draft.value = { id: service.id, name: service.name, description: service.description, minutes: service.minutes, price: service.price ? formatMoney(service.price, locale.value).replace(/[^\d.,-]/g, '') : '' }
}

async function save() {
  if (!valid.value) return
  saving.value = true
  const body = { name: draft.value.name.trim(), description: draft.value.description.trim(), minutes: draft.value.minutes, price: typedPrice.value ?? null }
  try {
    if (draft.value.id) await $fetch(`${API}/${draft.value.id}`, { method: 'PATCH', body })
    else await $fetch(API, { method: 'POST', body })
    toast.add({ title: t(draft.value.id ? 'appointments.services.saved' : 'appointments.services.added'), color: 'success' })
    draft.value = blank()
    await refresh()
  } catch (failure) {
    toast.add({ title: t('appointments.services.failed'), description: apiFormErrors(failure)[0]?.message ?? apiErrorMessage(failure), color: 'error' })
  } finally {
    saving.value = false
  }
}

async function move(service: Service, direction: 'up' | 'down') {
  try {
    services.value = await $fetch<Service[]>(`${API}/${service.id}/move`, { method: 'POST', body: { direction } })
  } catch (failure) {
    toast.add({ title: t('appointments.services.failed'), description: apiErrorMessage(failure), color: 'error' })
    await refresh()
  }
}

async function remove(service: Service) {
  const ok = await confirm({
    title: t('appointments.services.removeTitle', { name: service.name }),
    description: t('appointments.services.removeDescription'),
    confirmLabel: t('appointments.services.remove'),
    danger: true
  })
  if (!ok) return
  try {
    const { archived: kept } = await $fetch<{ archived: boolean }>(`${API}/${service.id}`, { method: 'DELETE' })
    toast.add({ title: t(kept ? 'appointments.services.archived' : 'appointments.services.removed'), color: 'success' })
    if (draft.value.id === service.id) draft.value = blank()
    await refresh()
  } catch (failure) {
    toast.add({ title: t('appointments.services.failed'), description: apiErrorMessage(failure), color: 'error' })
  }
}

async function restore(service: Service) {
  try {
    await $fetch(`${API}/${service.id}`, { method: 'PATCH', body: { archived: false } })
    toast.add({ title: t('appointments.services.restored'), color: 'success' })
    await refresh()
  } catch (failure) {
    toast.add({ title: t('appointments.services.failed'), description: apiErrorMessage(failure), color: 'error' })
  }
}
</script>

<template>
  <div class="flex flex-col gap-6">
    <ListError v-if="error" :error="error" @retry="refresh()" />
    <UEmpty v-else-if="!offered.length" icon="i-lucide-wrench" :description="t('appointments.services.empty')" />
    <ul v-else class="flex flex-col divide-y divide-default rounded-md border border-default">
      <li v-for="(service, index) in offered" :key="service.id" class="flex flex-wrap items-center gap-x-4 gap-y-1 p-3 text-sm" data-testid="appointment-service">
        <div class="min-w-0 flex-1">
          <p class="font-medium text-highlighted">
            {{ service.name }}
          </p>
          <p v-if="service.description" class="text-muted">
            {{ service.description }}
          </p>
        </div>
        <span class="tabular-nums">{{ t('appointments.services.minutesShort', { minutes: service.minutes }) }}</span>
        <span class="w-24 text-right tabular-nums">{{ priceOf(service) }}</span>
        <div v-if="can('appointments.manage')" class="flex items-center gap-1">
          <UButton icon="i-lucide-arrow-up" color="neutral" variant="ghost" size="sm" :disabled="index === 0" :aria-label="t('appointments.services.up', { name: service.name })" @click="move(service, 'up')" />
          <UButton icon="i-lucide-arrow-down" color="neutral" variant="ghost" size="sm" :disabled="index === offered.length - 1" :aria-label="t('appointments.services.down', { name: service.name })" @click="move(service, 'down')" />
          <UButton :label="t('appointments.services.edit')" :aria-label="t('appointments.services.editLabel', { name: service.name })" color="neutral" variant="ghost" size="sm" @click="edit(service)" />
          <UButton :label="t('appointments.services.remove')" :aria-label="t('appointments.services.removeLabel', { name: service.name })" color="neutral" variant="ghost" size="sm" @click="remove(service)" />
        </div>
      </li>
    </ul>

    <section v-if="archived.length" class="flex flex-col gap-2">
      <SectionLabel as="h2">
        {{ t('appointments.services.archivedTitle') }}
      </SectionLabel>
      <ul class="flex flex-col divide-y divide-default rounded-md border border-default">
        <li v-for="service in archived" :key="service.id" class="flex items-center justify-between gap-4 p-3 text-sm text-muted" data-testid="appointment-service-archived">
          <span>{{ service.name }}</span>
          <UButton
            v-if="can('appointments.manage')"
            :label="t('appointments.services.restore')"
            :aria-label="t('appointments.services.restoreLabel', { name: service.name })"
            color="neutral"
            variant="ghost"
            size="sm"
            @click="restore(service)"
          />
        </li>
      </ul>
    </section>

    <form v-if="can('appointments.manage')" class="grid gap-4 sm:grid-cols-2" data-testid="appointment-service-form" @submit.prevent="save">
      <SectionLabel as="h2" class="sm:col-span-2">
        {{ draft.id ? t('appointments.services.editTitle', { name: draft.name }) : t('appointments.services.addTitle') }}
      </SectionLabel>
      <UFormField :label="t('appointments.services.name')" class="sm:col-span-2">
        <UInput v-model="draft.name" :maxlength="120" class="w-full" />
      </UFormField>
      <UFormField :label="t('appointments.services.description')" class="sm:col-span-2">
        <UInput v-model="draft.description" :maxlength="500" class="w-full" />
      </UFormField>
      <UFormField :label="t('appointments.services.minutes')" :help="t('appointments.services.minutesHelp')">
        <UInputNumber v-model="draft.minutes" :min="5" :max="480" :step="5" />
      </UFormField>
      <UFormField
        :label="t('appointments.services.price')"
        :help="t('appointments.services.priceHelp')"
        :error="typedPrice === undefined ? t('appointments.services.priceInvalid') : undefined"
      >
        <UInput v-model="draft.price" inputmode="decimal" :placeholder="t('appointments.services.pricePlaceholder')" />
      </UFormField>
      <div class="flex gap-2 sm:col-span-2">
        <UButton type="submit" :label="t(draft.id ? 'appointments.services.save' : 'appointments.services.add')" :loading="saving" :disabled="!valid" />
        <UButton v-if="draft.id" :label="t('appointments.services.stopEditing')" color="neutral" variant="outline" @click="draft = blank()" />
      </div>
    </form>
  </div>
</template>
