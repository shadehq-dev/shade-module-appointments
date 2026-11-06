import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import appointments from '../../plugin'
// Pages are the website plugin's (decision 0013): loaded beside this one.
import website from 'shade-plugin-website'
import { websiteCollections } from 'shade-plugin-website/collections'
import { appointmentsBookings, appointmentsLocations } from '../../server/appointments.sql'
import {
  deletePluginBackup,
  exportPluginData,
  getPluginBackup,
  listPluginBackups,
  listPlugins,
  refreshPluginSwitch,
  setPluginEnabled,
  tables,
  turnOffPlugin,
  uninstallPlugin,
  updateEmailSettings,
  updatePluginSettings
} from '@shadestack/plugin-sdk/testing'
import { SYSTEM_ACTOR_ID, type ServiceContext } from '@shadestack/plugin-sdk/server'
import {
  TEST_DATABASE_URL,
  builtinCollections,
  clearCollections,
  createTestDatabase,
  createVault,
  isPluginOn,
  loadPlugins,
  noopHooks,
  registerCollectionActions,
  registerCollections,
  resetPermissions,
  setPluginSwitch,
  type TestDatabase
} from '@shadestack/plugin-sdk/testing'

const vault = createVault('a-test-secret-that-is-long-enough-to-use')

const pluginsDir = fileURLToPath(new URL('../../..', import.meta.url))

// The guided turn-off and uninstall (features/plugin-manager/server/turn-off.ts), on the appointments plugin.
describe.skipIf(!TEST_DATABASE_URL)('turning a plugin off: appointments', () => {
  let test: TestDatabase

  beforeAll(async () => {
    test = await createTestDatabase()
    // The content model first: loading the plugins registers it again with theirs (SHADE's cleanup step 6).
    registerCollections([...builtinCollections, ...websiteCollections])
    registerCollectionActions([...builtinCollections, ...websiteCollections])
    await loadPlugins([website, appointments], { db: test.db, migrate: true, pluginsDir })
  })
  afterAll(async () => {
    setPluginSwitch([], [])
    clearCollections()
    resetPermissions()
    await test.drop()
  })
  beforeEach(async () => {
    await test.db.delete(tables.plugins)
    await test.db.delete(appointmentsBookings)
    await test.db.insert(tables.plugins).values({ name: 'website', enabled: true, settings: {} })
    await refreshPluginSwitch(test.db)
    // Appointments need email and somewhere to send bookings before they can be switched on.
    await updateEmailSettings(admin(), { driver: 'smtp', fromName: 'Voorbeeld', fromAddress: 'info@example.org', smtp: { host: 'smtp.example.org', port: 587, secure: false, username: '' } })
    await updatePluginSettings(admin(), 'appointments', { values: { recipients: ['info@example.org'] } })
  })

  const admin = (): ServiceContext => ({
    db: test.db,
    actor: { id: SYSTEM_ACTOR_ID, role: 'admin', name: 'CLI' },
    via: 'admin',
    get files(): never {
      throw new Error('unused')
    },
    rebuild: { request: () => {}, flush: async () => {} },
    hooks: noopHooks,
    vault
  })

  // A past appointment: data the plugin keeps, but nothing a guard worries about.
  const submission = () => test.db.insert(appointmentsBookings).values({ bookingId: crypto.randomUUID(), startsAt: new Date('2026-01-05T09:00:00Z'), endsAt: new Date('2026-01-05T09:30:00Z'), name: 'Ann', email: 'ann@example.org', note: 'Hallo' })

  it('exports, then uninstalls with a backup', async () => {
    await submission()
    const exported = await exportPluginData(admin(), 'appointments')
    expect(exported.rows).toBe(1)
    expect(exported.data).toMatchObject({ plugin: 'appointments', tables: { appointments_bookings: [{ name: 'Ann', email: 'ann@example.org' }] } })

    await setPluginEnabled(admin(), 'appointments', { enabled: true })
    await expect(uninstallPlugin(admin(), 'appointments', { confirm: 'appointments' })).rejects.toMatchObject({ code: 'CONFLICT' })
    await turnOffPlugin(admin(), 'appointments', { confirm: 'appointments' })
    await expect(uninstallPlugin(admin(), 'appointments', { confirm: 'wrong' })).rejects.toMatchObject({ code: 'VALIDATION' })

    const backup = await uninstallPlugin(admin(), 'appointments', { confirm: 'appointments' })
    expect(backup).toMatchObject({ plugin: 'appointments', rows: 1 })
    expect(await test.db.select().from(appointmentsBookings)).toEqual([])
    expect((await test.db.select().from(tables.plugins)).map(row => row.name)).toEqual(['website'])
    expect((await listPluginBackups(admin())).map(item => item.id)).toEqual([backup.id])
    expect(await getPluginBackup(admin(), backup.id)).toMatchObject({ tables: { appointments_bookings: [{ note: 'Hallo' }] } })

    await deletePluginBackup(admin(), backup.id)
    expect(await listPluginBackups(admin())).toEqual([])
    const actions = (await test.db.select({ action: tables.auditLog.action }).from(tables.auditLog)).map(entry => entry.action)
    expect(actions).toEqual(expect.arrayContaining(['plugins.export', 'plugins.uninstall', 'plugins.backup.download', 'plugins.backup.delete']))
  })

  it('takes its user roles with it on uninstall, in the backup, and leaves other plugins’ (SHADE decision 0011)', async () => {
    const [mia] = await test.db.insert(tables.users).values({ email: 'mia@example.org', name: 'Mia', emailVerified: true }).returning()
    const [voorbeeld] = await test.db.insert(appointmentsLocations).values({ name: 'Voorbeeld' }).returning()
    await test.db.insert(tables.userMemberships).values([
      { userId: mia!.id, role: 'appointments:manager', scope: voorbeeld!.id, scopeTable: 'locations' },
      { userId: mia!.id, role: 'other:fan', scope: null }
    ])
    const backup = await uninstallPlugin(admin(), 'appointments', { confirm: 'appointments' })
    expect(await getPluginBackup(admin(), backup.id)).toMatchObject({ tables: { user_memberships: [{ role: 'appointments:manager', scope: voorbeeld!.id }] } })
    // Installed again, nobody has its roles until they are given again.
    expect((await test.db.select().from(tables.userMemberships)).map(row => row.role)).toEqual(['other:fan'])
    await deletePluginBackup(admin(), backup.id)
    await test.db.delete(tables.users)
  })

  it('stops at a guard that blocks', async () => {
    await setPluginEnabled(admin(), 'appointments', { enabled: true })
    const guards = appointments.guards
    appointments.guards = async () => [{ level: 'block', message: 'A booking starts within 24 hours.' }]
    try {
      await expect(turnOffPlugin(admin(), 'appointments', {})).rejects.toMatchObject({ code: 'CONFLICT', message: 'A booking starts within 24 hours.' })
    } finally {
      appointments.guards = guards
    }
  })

  it('tells the other admins in their language, and runs the uninstall hook after the backup', async () => {
    const sent: { to: string[], subject: string, text: string }[] = []
    const withMail = (): ServiceContext => Object.assign(Object.create(admin()), { mail: { send: async (message: { to: string[], subject: string, text: string }) => void sent.push(message) } })
    await test.db.insert(tables.teamMembers).values([
      { email: 'bea@example.org', name: 'Bea', role: 'admin', locale: 'nl' },
      { email: 'cas@example.org', name: 'Cas', role: 'admin', active: false },
      { email: 'dirk@example.org', name: 'Dirk', role: 'editor' }
    ])
    try {
      await setPluginEnabled(admin(), 'appointments', { enabled: true })
      await turnOffPlugin(withMail(), 'appointments', {})
      // Only the other active admins: Bea, in Dutch.
      expect(sent).toMatchObject([{ to: ['bea@example.org'], subject: 'De plug-in appointments is uitgezet' }])
      expect(sent[0]!.text).toContain('CLI heeft de plug-in appointments uitgezet.')

      const calls: string[] = []
      appointments.onUninstall = async (ctx) => {
        calls.push(`backups: ${(await ctx.db.select().from(tables.pluginBackups)).length}`)
        throw new Error('the outside service is down')
      }
      await submission()
      await expect(uninstallPlugin(admin(), 'appointments', { confirm: 'appointments' })).rejects.toThrow('the outside service is down')
      expect(calls).toEqual(['backups: 1']) // the backup was there when the hook ran
      // It failed, so nothing was removed: not the data, not the backup.
      expect(await test.db.$count(appointmentsBookings)).toBe(1)
      expect(await test.db.$count(tables.pluginBackups)).toBe(0)

      appointments.onUninstall = async () => void calls.push('cleaned up')
      await uninstallPlugin(admin(), 'appointments', { confirm: 'appointments' })
      expect(calls).toContain('cleaned up')
      expect(await test.db.$count(appointmentsBookings)).toBe(0)
    } finally {
      delete appointments.onUninstall
      await test.db.delete(tables.pluginBackups)
      await test.db.delete(tables.teamMembers)
    }
  })
})
