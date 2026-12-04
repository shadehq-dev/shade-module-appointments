import { and, asc, count, eq, gt, inArray, isNull, lt, desc, sql } from 'drizzle-orm'
import { assertCan, conflict, formatMoney, money, normalizeUuid, notFound, parseInput, recordAudit, validation, type ServiceContext } from '@shadestack/module-sdk/server'
import { MoveServiceInput, SERVICE_CURRENCY, ServiceChange, ServiceInput, type Service } from '../shared/schema.ts'
import { appointmentsBookings, appointmentsServices } from './appointments.sql.ts'

/*
 * Services (batch BK1): what visitors book, each with its own length and, when the business shows one, its price. The
 * booking form asks for one first, and the free times follow its length (`server/calendar.ts`). Every service is
 * offered at every location. Without services the module books as before: one length, the slot length.
 */

type ServiceRow = typeof appointmentsServices.$inferSelect

const toService = (row: ServiceRow): Service => ({
  id: row.id,
  name: row.name,
  description: row.description,
  minutes: row.durationMinutes,
  price: row.priceAmount === null ? null : money(row.priceAmount, row.priceCurrency),
  archived: !!row.archivedAt
})

/** The business's order: by position, then the oldest first. */
const ordered = [asc(appointmentsServices.position), asc(appointmentsServices.createdAt), asc(appointmentsServices.id)]

/** The services offered on the site (not archived), in the business's order. */
export async function offeredServices(db: ServiceContext['db']): Promise<Service[]> {
  return (await db.select().from(appointmentsServices).where(isNull(appointmentsServices.archivedAt)).orderBy(...ordered)).map(toService)
}

/**
 * The service a visitor chose, among those offered: `id`, or the first without one. Null when the business has no
 * services (it books the slot length). VALIDATION on `serviceId` for an id that is none of them (archived since, say).
 */
export async function chosenService(db: ServiceContext['db'], id: string | undefined, options: { firstWhenNone?: boolean } = {}): Promise<Service | null> {
  const offered = await offeredServices(db)
  if (!offered.length) return null
  const found = id ? offered.find(service => service.id === id) : options.firstWhenNone ? offered[0] : undefined
  if (!found) throw validation('Invalid input', [{ path: 'serviceId', message: 'Choose a service' }])
  return found
}

/** The names of the services rows refer to, by id: archived ones too. */
export async function serviceNames(db: ServiceContext['db'], ids: readonly (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => !!id))]
  if (!wanted.length) return new Map()
  const rows = await db.select({ id: appointmentsServices.id, name: appointmentsServices.name }).from(appointmentsServices).where(inArray(appointmentsServices.id, wanted))
  return new Map(rows.map(row => [row.id, row.name]))
}

/** A service's price written in `locale` (`€ 17,50`), or empty without one. */
export const priceText = (service: Pick<Service, 'price'>, locale: string): string => service.price ? formatMoney(service.price, locale) : ''

// ─── the admin's Services tab ────────────────────────────────────────────────────────────────────

/** Every service, the archived ones last, each in the business's order. Permission `appointments.read`. */
export async function listServices(ctx: ServiceContext): Promise<Service[]> {
  assertCan(ctx.actor, 'appointments.read')
  const rows = await ctx.db.select().from(appointmentsServices).orderBy(sql`${appointmentsServices.archivedAt} is not null`, ...ordered)
  return rows.map(toService)
}

/** The columns of a service's text, length and price. */
const columnsOf = (input: { name?: string, description?: string, minutes?: number, price?: { amount: number, currency: string } | null }) => ({
  ...(input.name !== undefined ? { name: input.name } : {}),
  ...(input.description !== undefined ? { description: input.description } : {}),
  ...(input.minutes !== undefined ? { durationMinutes: input.minutes } : {}),
  ...(input.price !== undefined ? { priceAmount: input.price?.amount ?? null, priceCurrency: input.price?.currency ?? SERVICE_CURRENCY } : {})
})

/** A price is in the services' currency (euros): the business has one. VALIDATION otherwise. */
function assertCurrency(price: { currency: string } | null | undefined): void {
  if (price && price.currency !== SERVICE_CURRENCY) throw validation('Invalid input', [{ path: 'price', message: 'Prices are in euros' }])
}

/** Adds a service, last in the list. Permission `appointments.manage`. Audited. */
export async function createService(ctx: ServiceContext, input: unknown): Promise<Service> {
  assertCan(ctx.actor, 'appointments.manage')
  const parsed = parseInput(ServiceInput, input)
  assertCurrency(parsed.price)
  return ctx.db.transaction(async (tx) => {
    const [last] = await tx.select({ position: sql<number>`coalesce(max(${appointmentsServices.position}), -1)::int` }).from(appointmentsServices)
    const [row] = await tx.insert(appointmentsServices).values({ ...columnsOf(parsed), name: parsed.name, durationMinutes: parsed.minutes, position: (last?.position ?? -1) + 1 }).returning()
    await recordAudit(tx, ctx, { action: 'appointments.manage', targetType: 'appointment-service', targetId: row!.id, summary: `Added the service ${row!.name}` })
    return toService(row!)
  })
}

/**
 * Changes a service: its name, description, length or price, or puts an archived one back on the site
 * (`archived: false`). Bookings made already keep their time and the price they were booked at. Permission
 * `appointments.manage`. NOT_FOUND. Audited.
 */
export async function updateService(ctx: ServiceContext, id: string, input: unknown): Promise<Service> {
  assertCan(ctx.actor, 'appointments.manage')
  const parsed = parseInput(ServiceChange, input)
  assertCurrency(parsed.price)
  const key = normalizeUuid(id)
  return ctx.db.transaction(async (tx) => {
    const [row] = key
      ? await tx.update(appointmentsServices).set({ ...columnsOf(parsed), ...(parsed.archived === false ? { archivedAt: null } : {}) }).where(eq(appointmentsServices.id, key)).returning()
      : []
    if (!row) throw notFound('Service not found')
    await recordAudit(tx, ctx, { action: 'appointments.manage', targetType: 'appointment-service', targetId: row.id, summary: parsed.archived === false ? `Put the service ${row.name} back on the site` : `Changed the service ${row.name}` })
    return toService(row)
  })
}

/**
 * Takes a service off the site: deleted when no booking names it, archived otherwise (its bookings keep it, and it can
 * be put back). Answers which. Permission `appointments.manage`. NOT_FOUND. Audited.
 */
export async function removeService(ctx: ServiceContext, id: string): Promise<{ archived: boolean }> {
  assertCan(ctx.actor, 'appointments.manage')
  const key = normalizeUuid(id)
  return ctx.db.transaction(async (tx) => {
    // Locked first: a booking of it being stored now ends before the count below, or waits and finds it archived.
    const [row] = key ? await tx.select().from(appointmentsServices).where(eq(appointmentsServices.id, key)).for('update') : []
    if (!row) throw notFound('Service not found')
    const [used] = await tx.select({ value: count() }).from(appointmentsBookings).where(eq(appointmentsBookings.serviceId, row.id))
    const archived = (used?.value ?? 0) > 0
    if (archived) await tx.update(appointmentsServices).set({ archivedAt: row.archivedAt ?? new Date() }).where(eq(appointmentsServices.id, row.id))
    else await tx.delete(appointmentsServices).where(eq(appointmentsServices.id, row.id))
    await recordAudit(tx, ctx, { action: 'appointments.manage', targetType: 'appointment-service', targetId: row.id, summary: archived ? `Archived the service ${row.name}` : `Deleted the service ${row.name}` })
    return { archived }
  })
}

/**
 * Moves a service one place up or down the list visitors choose from (it swaps with its neighbour; the first stays
 * first). Permission `appointments.manage`. NOT_FOUND. CONFLICT `appointments.errors.changedMeanwhile` when the list
 * changed under it.
 */
export async function moveService(ctx: ServiceContext, id: string, input: unknown): Promise<Service[]> {
  assertCan(ctx.actor, 'appointments.manage')
  const { direction } = parseInput(MoveServiceInput, input)
  const key = normalizeUuid(id)
  await ctx.db.transaction(async (tx) => {
    const [row] = key ? await tx.select().from(appointmentsServices).where(eq(appointmentsServices.id, key)).for('update') : []
    if (!row) throw notFound('Service not found')
    const [neighbour] = await tx.select().from(appointmentsServices)
      .where(and(direction === 'up' ? lt(appointmentsServices.position, row.position) : gt(appointmentsServices.position, row.position)))
      .orderBy(direction === 'up' ? desc(appointmentsServices.position) : asc(appointmentsServices.position)).limit(1).for('update')
    if (!neighbour) return
    const moved = await tx.update(appointmentsServices).set({ position: neighbour.position }).where(and(eq(appointmentsServices.id, row.id), eq(appointmentsServices.position, row.position))).returning()
    if (!moved.length) throw conflict({ key: 'appointments.errors.changedMeanwhile' }, 'Someone else changed this meanwhile. Reload to see their changes.')
    await tx.update(appointmentsServices).set({ position: row.position }).where(eq(appointmentsServices.id, neighbour.id))
    await recordAudit(tx, ctx, { action: 'appointments.manage', targetType: 'appointment-service', targetId: row.id, summary: `Moved the service ${row.name} ${direction}` })
  })
  return listServices(ctx)
}
