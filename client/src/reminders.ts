import { createStore, type Store, type StoreState } from '@shadestack/client/store'
import { act, type StoreError } from './errors.ts'
import { getMyReminders, setMyReminders, type RouteOptions } from './routes.ts'
import type { ReminderMethod } from './types.ts'

/*
 * The notification methods the signed-in visitor's appointment reminders reach them through: their own choice, kept
 * with their account by SHADE. Email is the only method so far; one that is chosen but not `ready` falls back to email.
 * Made per page, never at module level.
 */

export interface ReminderChoiceData {
  /** The methods reminders can reach the visitor through; null until loaded. */
  methods: ReminderMethod[] | null
}

export type ReminderChoiceState = StoreState<ReminderChoiceData, StoreError>

export interface ReminderChoice {
  store: Store<ReminderChoiceState>
  load: () => Promise<void>
  /** Chooses the methods by name (the others are not chosen); `methods` becomes what SHADE kept. */
  choose: (methods: readonly string[]) => Promise<void>
}

export function createReminderChoice(options: RouteOptions = {}): ReminderChoice {
  const handle = createStore<ReminderChoiceState>({ status: 'idle', data: { methods: null }, error: null })
  return {
    store: handle.store,
    load: () => act(handle.update, 'loading', async () => ({ methods: (await getMyReminders(options)).methods })),
    choose: methods => act(handle.update, 'saving', async () => ({ methods: (await setMyReminders(methods, options)).methods }))
  }
}
