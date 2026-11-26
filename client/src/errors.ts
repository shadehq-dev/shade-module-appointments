import { ShadeApiError } from '@shadestack/client'
import type { StoreState } from '@shadestack/client/store'

/**
 * What a store keeps of a failed action, for a page to show: the HTTP status (0: no answer, the network), SHADE's
 * code, the message's key (`appointments.errors.timeTaken`, `api.errors.maintenance`), which picks the words, and the
 * refused fields' messages by field (`fields.email`), to show beside them. The words themselves are the frontend's
 * (`@shadestack/appointments-client/locales/en.json` has the plugin's).
 */
export interface StoreError {
  status: number
  code: string | null
  key: string | null
  message: string
  fields: Record<string, string>
}

/** A store's error from what an action threw. */
export function storeError(error: unknown): StoreError {
  if (error instanceof ShadeApiError) {
    const fields: Record<string, string> = {}
    for (const issue of error.issues ?? []) if (issue.path && !(issue.path in fields)) fields[issue.path] = issue.message
    return { status: error.status, code: error.code ?? null, key: error.key ?? null, message: error.message, fields }
  }
  return { status: 0, code: null, key: null, message: error instanceof Error ? error.message : String(error), fields: {} }
}

/**
 * Runs `work` as a store's action: `status` while it runs, then `idle` with the data it gives, in one change; when it
 * fails, `error` with what it threw, which it throws again (the caller sees the `ShadeApiError` itself).
 */
export async function act<T extends StoreState<object, StoreError>>(update: (change: (state: T) => T) => void, status: 'loading' | 'saving', work: () => Promise<NoInfer<Partial<T['data']>>>): Promise<void> {
  update(state => ({ ...state, status, error: null }))
  try {
    const data = await work()
    update(state => ({ ...state, data: { ...state.data, ...data }, status: 'idle' }))
  } catch (error) {
    update(state => ({ ...state, status: 'error', error: storeError(error) }))
    throw error
  }
}

/** Whether an action was stopped on purpose (a newer one replaced it): nothing to show. */
export function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}
