import { fileURLToPath } from 'node:url'
import { findVisitorSocket } from '@shadestack/module-sdk/server'
import { loadModules } from '@shadestack/module-sdk/testing'
import { checkComponent } from '@shadestack/module-website/sdk/testing'
import { beforeAll, describe, expect, it } from 'vitest'
import plugin from '../../module.ts'
import { STARTERS } from '../../server/starters.ts'

// Each starter is a component the website editor takes as it is, with the starters it requires (review rendering 3):
// checked here, not first when an admin adds it.
describe('the starter components', () => {
  // Its data sources and visitor routes, which the starters read and call.
  beforeAll(async () => {
    // No database: the registry is all the check reads.
    await loadModules([plugin], { db: undefined as never, migrate: false, moduleDirs: { [plugin.name]: fileURLToPath(new URL('../..', import.meta.url)) } })
  })

  for (const starter of STARTERS) {
    it(`${starter.name} is a component the editor takes`, () => {
      expect(checkComponent(starter as never, { uses: STARTERS as never })).toEqual([])
    })
  }

  it('finds the live free times socket and the messages a visitor may send on it, as the editor checks the Free times starter', () => {
    expect(findVisitorSocket('appointments', '/slots/live')).toEqual({ messages: ['refresh'] })
    expect(findVisitorSocket('appointments', '/slots')).toBeUndefined()
    expect(findVisitorSocket('nobody', '/slots/live')).toBeUndefined()
  })
})
