import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import appointments from '../../module.ts'
// Pages are the website module's (decision 0012): loaded beside this one.
import website from '@shadestack/module-website'
import { websiteCollections } from '@shadestack/module-website/collections'
import { appointmentsBookings, appointmentsLocations } from '../../server/appointments.sql.ts'
import {
  deleteModuleBackup,
  exportModuleData,
  getModuleBackup,
  listModuleBackups,
  listInstalledModules,
  refreshInstalledModuleSwitch,
  setModuleEnabled,
  tables,
  turnOffModule,
  uninstallModule,
  updateEmailSettings,
  updateModuleSettings
} from '@shadestack/module-sdk/testing'
import { findOrAddContact, SYSTEM_ACTOR_ID, type ServiceContext } from '@shadestack/module-sdk/server'
import { registerServicePortsFor } from '../../../../shade/shade/kernel/service-ports.ts'
import {
  createVault,
  isInstalledModuleOn,
  log,
  trace,
  testInstance,
  type TestInstance
} from '@shadestack/module-sdk/testing'

const modulesDir = fileURLToPath(new URL('../../..', import.meta.url))

// The guided turn-off and uninstall (features/packages/server/turn-off.ts), on the appointments module.
describe('turning a plugin off: appointments', () => {
  let test: TestInstance

  beforeAll(async () => {
    test = await testInstance([website, appointments], { modulesDir })
  })
  afterAll(() => test.close())
  beforeEach(async () => {
    await test.owner.delete(tables.modules)
    await test.owner.delete(appointmentsBookings)
    await test.owner.insert(tables.modules).values({ name: 'website', enabled: true, settings: {} })
    await refreshInstalledModuleSwitch(test.owner)
    // Appointments need email and somewhere to send bookings before they can be switched on.
    await updateEmailSettings(admin(), { driver: 'smtp', fromName: 'Voorbeeld', fromAddress: 'info@example.org', smtp: { host: 'smtp.example.org', port: 587, secure: false, username: '' } })
    await updateModuleSettings(admin(), 'appointments', { values: { recipients: ['info@example.org'] } })
  })

  const admin = (): ServiceContext => test.ctx('admin', { plugin: 'appointments', extra: { actor: { id: SYSTEM_ACTOR_ID, role: 'admin', name: 'CLI' } } })

  // A past appointment: data the module keeps, but nothing a guard worries about.
  const submission = async () => test.owner.insert(appointmentsBookings).values({ holdId: crypto.randomUUID(), startsAt: new Date('2026-01-05T09:00:00Z'), endsAt: new Date('2026-01-05T09:30:00Z'), name: 'Ann', contactId: await findOrAddContact(admin(), { email: 'ann@example.org' }), note: 'Hallo' })

  it('exports, then uninstalls with a backup', async () => {
    await submission()
    const exported = await exportModuleData(admin(), 'appointments')
    expect(exported.rows).toBe(1)
    // The address is core's contact's (SHADE decision 0002 point 24): the module's rows refer to it.
    expect(exported.data).toMatchObject({ plugin: 'appointments', tables: { appointments_bookings: [{ name: 'Ann', contactId: await findOrAddContact(admin(), { email: 'ann@example.org' }) }] } })

    await setModuleEnabled(admin(), 'appointments', { enabled: true })
    await expect(uninstallModule(admin(), 'appointments', { confirm: 'appointments' })).rejects.toMatchObject({ code: 'CONFLICT' })
    // It holds a booking, and still switches off without its name typed: only uninstalling asks for it.
    await turnOffModule(admin(), 'appointments', {})
    await expect(uninstallModule(admin(), 'appointments', { confirm: 'wrong' })).rejects.toMatchObject({ code: 'VALIDATION' })

    const backup = await uninstallModule(admin(), 'appointments', { confirm: 'appointments' })
    expect(backup).toMatchObject({ plugin: 'appointments', rows: 1 })
    expect(await test.owner.select().from(appointmentsBookings)).toEqual([])
    expect((await test.owner.select().from(tables.modules)).map(row => row.name)).toEqual(['website'])
    expect((await listModuleBackups(admin())).map(item => item.id)).toEqual([backup.id])
    expect(await getModuleBackup(admin(), backup.id)).toMatchObject({ tables: { appointments_bookings: [{ note: 'Hallo' }] } })

    await deleteModuleBackup(admin(), backup.id)
    expect(await listModuleBackups(admin())).toEqual([])
    const actions = (await test.owner.select({ action: tables.auditLog.action }).from(tables.auditLog)).map(entry => entry.action)
    expect(actions).toEqual(expect.arrayContaining(['packages.export', 'packages.uninstall', 'packages.backup.download', 'packages.backup.delete']))
  })

  it('takes its account roles with it on uninstall, in the backup, and leaves other plugins’ (SHADE decision 0009)', async () => {
    const [mia] = await test.owner.insert(tables.accounts).values({ email: 'mia@example.org', name: 'Mia' }).returning()
    await test.owner.insert(tables.accountLogins).values({ id: mia!.id, email: mia!.email, name: mia!.name, emailVerified: true })
    const [voorbeeld] = await test.owner.insert(appointmentsLocations).values({ name: 'Voorbeeld' }).returning()
    await test.owner.insert(tables.accountRoles).values([
      { accountId: mia!.id, role: 'appointments:booking-manager', scope: voorbeeld!.id, scopeTable: 'locations' },
      { accountId: mia!.id, role: 'other:fan', scope: null }
    ])
    const backup = await uninstallModule(admin(), 'appointments', { confirm: 'appointments' })
    expect(await getModuleBackup(admin(), backup.id)).toMatchObject({ tables: { account_roles: [{ role: 'appointments:booking-manager', scope: voorbeeld!.id }] } })
    // Installed again, nobody has its roles until they are given again.
    expect((await test.owner.select().from(tables.accountRoles)).map(row => row.role)).toEqual(['other:fan'])
    await deleteModuleBackup(admin(), backup.id)
    await test.owner.delete(tables.accounts)
  })

  it('stops at a guard that blocks', async () => {
    await setModuleEnabled(admin(), 'appointments', { enabled: true })
    const guards = appointments.guards
    appointments.guards = async () => [{ level: 'block', message: 'A booking starts within 24 hours.' }]
    try {
      await expect(turnOffModule(admin(), 'appointments', {})).rejects.toMatchObject({ code: 'CONFLICT', message: 'A booking starts within 24 hours.' })
    } finally {
      appointments.guards = guards
    }
  })

  it('tells the other admins in their language, and runs the uninstall hook after the backup', async () => {
    const sent: { to: string[], subject: string, text: string }[] = []
    // The turn-off's email is core's own, not a module's, and the test instance only makes modules' contexts: made by hand.
    const withMail = (): ServiceContext => {
      const made = {
        db: test.ctx().db,
        actor: { id: SYSTEM_ACTOR_ID, role: 'admin', name: 'CLI' },
        via: 'admin',
        get files(): never {
          throw new Error('unused')
        },
        rebuild: { request: () => {}, flush: async () => {} },
        log,
        trace,
        vault: createVault('a-test-secret-that-is-long-enough-to-use')
      } as ServiceContext
      return registerServicePortsFor(made, { mail: { send: async (message: { to: string[], subject: string, text: string }) => void sent.push(message) } })
    }
    await test.owner.insert(tables.teamMembers).values([
      { email: 'bea@example.org', name: 'Bea', role: 'admin', locale: 'nl' },
      { email: 'cas@example.org', name: 'Cas', role: 'admin', active: false },
      { email: 'dirk@example.org', name: 'Dirk', role: 'editor' }
    ])
    await updateEmailSettings(admin(), { driver: 'smtp', fromName: 'Voorbeeld', fromAddress: 'info@example.org', smtp: { host: 'smtp.example.org', port: 587, secure: false, username: '' } })
    try {
      await setModuleEnabled(admin(), 'appointments', { enabled: true })
      await turnOffModule(withMail(), 'appointments', {})
      // Only the other active admins: Bea, in Dutch.
      expect(sent).toMatchObject([{ to: ['bea@example.org'], subject: 'De module appointments is uitgezet' }])
      expect(sent[0]!.text).toContain('CLI heeft de module appointments uitgezet.')

      const calls: string[] = []
      appointments.onUninstall = async (ctx) => {
        calls.push(`backups: ${(await listModuleBackups(ctx)).length}`)
        throw new Error('the outside service is down')
      }
      await submission()
      await expect(uninstallModule(admin(), 'appointments', { confirm: 'appointments' })).rejects.toThrow('the outside service is down')
      expect(calls).toEqual(['backups: 1']) // the backup was there when the hook ran
      // It failed, so nothing was removed: not the data, not the backup.
      expect(await test.owner.$count(appointmentsBookings)).toBe(1)
      expect(await test.owner.$count(tables.moduleBackups)).toBe(0)

      appointments.onUninstall = async () => void calls.push('cleaned up')
      await uninstallModule(admin(), 'appointments', { confirm: 'appointments' })
      expect(calls).toContain('cleaned up')
      expect(await test.owner.$count(appointmentsBookings)).toBe(0)
    } finally {
      delete appointments.onUninstall
      await test.owner.delete(tables.moduleBackups)
      await test.owner.delete(tables.teamMembers)
    }
  })
})
