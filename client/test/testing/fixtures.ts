/** A call the fake `fetch` got. */
export interface FakeCall {
  method: string
  url: URL
  body: unknown
  headers: Record<string, string>
}

/** What the fake answers a call: a status (200 by default) and a JSON body. */
export type FakeAnswer = { status?: number, body?: unknown } | Promise<{ status?: number, body?: unknown }>

/** A `fetch` that answers what `answer` says, and keeps every call. */
export function fakeFetch(answer: (call: FakeCall) => FakeAnswer): { fetch: typeof fetch, calls: FakeCall[] } {
  const calls: FakeCall[] = []
  const fake = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const call: FakeCall = {
      method: init.method ?? 'GET',
      url: new URL(String(input), 'https://site.example.org'),
      body: typeof init.body === 'string' ? JSON.parse(init.body) as unknown : undefined,
      headers: init.headers as Record<string, string>
    }
    calls.push(call)
    const signal = init.signal
    const given = await answer(call)
    if (signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError')
    return new Response(given.body === undefined ? null : JSON.stringify(given.body), { status: given.status ?? 200, headers: { 'content-type': 'application/json' } })
  }
  return { fetch: fake as typeof fetch, calls }
}

/** The free times `GET /slots` might answer, with `over` changing any of it. */
export function slotsAnswer(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    timeZone: 'Europe/Amsterdam',
    from: '2026-12-01',
    to: '2026-12-14',
    lastDate: '2027-01-30',
    slots: [{ start: '2026-12-01T09:00:00.000+01:00', end: '2026-12-01T09:30:00.000+01:00', left: 1 }],
    days: [{ id: '2026-12-01', date: '2026-12-01', times: [{ id: '2026-12-01T09:00:00.000+01:00', start: '2026-12-01T09:00:00.000+01:00' }] }],
    full: [{ id: '2026-12-01T10:00:00.000+01:00', date: '2026-12-01', start: '2026-12-01T10:00:00.000+01:00', end: '2026-12-01T10:30:00.000+01:00' }],
    earlier: false,
    later: true,
    locations: [],
    services: [{ id: 'svc-1', name: 'Knippen', description: '', minutes: 30, price: null, priceText: '', label: 'Knippen, 30 min' }],
    serviceId: 'svc-1',
    requireConsent: true,
    consentText: 'Ik ga akkoord met hoe mijn gegevens worden gebruikt.',
    ...over
  }
}

/** A stand-in for the browser's WebSocket: every one made is kept, and a test opens, messages and closes it. */
export class FakeSocket extends EventTarget {
  static made: FakeSocket[] = []
  readyState = 0
  sent: string[] = []
  closedWith: number | null = null
  readonly url: string
  constructor(url: string) {
    super()
    this.url = url
    FakeSocket.made.push(this)
  }

  send(text: string): void {
    this.sent.push(text)
  }

  close(code = 1000): void {
    this.closedWith = code
    this.readyState = 3
  }

  open(): void {
    this.readyState = 1
    this.dispatchEvent(new Event('open'))
  }

  message(body: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(body) }))
  }
}

/** Lets the awaited work of an action finish. */
export const settle = () => new Promise(resolve => setTimeout(resolve, 0))
