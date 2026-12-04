import type * as z from 'zod'
import { describe, expectTypeOf, it } from 'vitest'
import type * as client from '../../client/src/types.ts'
import type * as schema from '../../shared/schema.ts'

/*
 * The client package's plain types against the schemas the routes declare: an answer is exactly the route's `answer`
 * as JSON, an input names exactly the fields the route takes and fits them. Checked by `pnpm typecheck`, so a route
 * that changes without the client package fails the module's checks.
 */

describe('the client package\'s types', () => {
  it('are the answers the routes declare', () => {
    expectTypeOf<client.SlotsAnswer>().toEqualTypeOf<z.output<typeof schema.SlotsAnswer>>()
    expectTypeOf<client.MyAppointmentsAnswer>().toEqualTypeOf<z.output<typeof schema.MyAppointmentsAnswer>>()
    expectTypeOf<client.MyRemindersAnswer>().toEqualTypeOf<z.output<typeof schema.MyRemindersAnswer>>()
  })

  it('name the fields the routes take, and fit them', () => {
    expectTypeOf<keyof client.SlotsQuery>().toEqualTypeOf<keyof z.input<typeof schema.SlotsQuery>>()
    expectTypeOf<client.SlotsQuery>().toExtend<z.input<typeof schema.SlotsQuery>>()
    expectTypeOf<keyof client.BookInput>().toEqualTypeOf<keyof z.input<typeof schema.BookInput>>()
    expectTypeOf<client.BookInput>().toExtend<z.input<typeof schema.BookInput>>()
    expectTypeOf<client.MyCancelInput>().toEqualTypeOf<z.input<typeof schema.MyCancelInput>>()
    expectTypeOf<client.MyRemindersInput>().toEqualTypeOf<z.input<typeof schema.MyRemindersInput>>()
  })
})
