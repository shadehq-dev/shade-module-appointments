import { createStore, type Store, type StoreState } from '@shadestack/client/store'
import { act, type StoreError } from './errors.ts'
import { cancelMyAppointment, listMyAppointments, type RouteOptions } from './routes.ts'
import type { MyAppointment } from './types.ts'

/*
 * The signed-in visitor's own appointments, framework-free (the account page's part, without the website module). The
 * routes need the visitor signed in: a 401 is the store's error, with status 401, for the page to send them to sign in.
 * Made per page, never at module level.
 */

export interface MyAppointmentsData {
  /** From today on; null until loaded. */
  appointments: MyAppointment[] | null
  /** The appointment being cancelled, while it is. */
  cancelling: string | null
}

export type MyAppointmentsState = StoreState<MyAppointmentsData, StoreError>

export interface MyAppointments {
  store: Store<MyAppointmentsState>
  load: () => Promise<void>
  /** Cancels one of them, then reads them again. */
  cancel: (id: string) => Promise<void>
}

export function createMyAppointments(options: RouteOptions = {}): MyAppointments {
  const handle = createStore<MyAppointmentsState>({ status: 'idle', data: { appointments: null, cancelling: null }, error: null })
  const setData = (data: Partial<MyAppointmentsData>) => handle.update(state => ({ ...state, data: { ...state.data, ...data } }))
  const read = async () => ({ appointments: (await listMyAppointments(options)).appointments })
  return {
    store: handle.store,
    load: () => act(handle.update, 'loading', read),
    cancel: async (id) => {
      setData({ cancelling: id })
      try {
        await act(handle.update, 'saving', async () => {
          await cancelMyAppointment(id, options)
          return { ...await read(), cancelling: null }
        })
      } finally {
        // Refused: it is no longer being cancelled.
        if (handle.store.getSnapshot().data.cancelling !== null) setData({ cancelling: null })
      }
    }
  }
}
