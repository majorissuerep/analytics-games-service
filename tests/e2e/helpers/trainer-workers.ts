import { expect, type Browser, type BrowserContext, type FrameLocator, type Page } from '@playwright/test'
import { Chess } from 'chess.js'
import { TRAINER_ENGINES, type TrainerEngine } from '../../../games/chess/trainer'
import type { TrainerWorkerEvent } from '../../../games/chess/trainer-game'
import type { TrainerWorkerRequest } from '../../../games/chess/trainer-uci'

type Outbound = TrainerWorkerRequest | { kind: 'evaluate' }
type WorkerJournal = { url: string; sent: Outbound[]; received: TrainerWorkerEvent[]; stopped: boolean }
type TraceWindow = Window & {
  trainerTrace: { jobs: WorkerJournal[]; release: () => void; stale: (index: number, data: TrainerWorkerEvent) => void }
}

// Observe real messages at the page/private-worker boundary. Optionally defer
// delivery of start long enough to attach a passive debugger to the supervisor.
export async function observeTrainer(context: BrowserContext, deferStart = false) {
  await context.addInitScript(({ deferStart }) => {
    if (location.pathname !== '/games/chess') return
    const jobs: WorkerJournal[] = []
    const workers: Worker[] = []
    const records = new WeakMap<Worker, WorkerJournal>()
    const held: (() => void)[] = []
    class TracedWorker extends Worker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options)
        if (options?.name !== 'chess-candidate-trainer') return
        const record: WorkerJournal = { url: new URL(String(url), location.href).href, sent: [], received: [], stopped: false }
        records.set(this, record)
        jobs.push(record)
        workers.push(this)
        this.addEventListener('message', ({ data }) => { record.received.push(data) })
      }
      postMessage(message: Outbound) {
        const record = records.get(this)
        record?.sent.push(message)
        if (record && deferStart && message.kind === 'start') held.push(() => super.postMessage(message))
        else super.postMessage(message)
      }
      terminate() {
        const record = records.get(this)
        if (record) record.stopped = true
        super.terminate()
      }
    }
    window.Worker = TracedWorker
    ;(window as unknown as TraceWindow).trainerTrace = {
      jobs,
      release: () => held.splice(0).forEach(send => send()),
      stale: (index, data) => { workers[index].dispatchEvent(new MessageEvent('message', { data })) },
    }
  }, { deferStart })
}

export function journal(frame: FrameLocator) {
  return frame.locator('html').evaluate(() => (window as unknown as TraceWindow).trainerTrace.jobs)
}

export function releaseTrainer(frame: FrameLocator) {
  return frame.locator('html').evaluate(() => (window as unknown as TraceWindow).trainerTrace.release())
}

export function staleMessage(frame: FrameLocator, index: number, data: TrainerWorkerEvent) {
  return frame.locator('html').evaluate((_, { index, data }) => (window as unknown as TraceWindow).trainerTrace.stale(index, data), { index, data })
}

type EngineObservation = { direction: 'command' | 'event'; value: string; time: number }
type EngineWorker = typeof globalThis & { trainerUciJournal: EngineObservation[] }

export function captureWorkerCommands(page: Page) {
  // The only deferred workers have the trainer name and will receive start
  // after the observer has attached; both WASM engines are otherwise untouched.
  return page.waitForEvent('worker', { predicate: worker => !worker.url().includes('/vendor/') }).then(async supervisor => {
    await supervisor.evaluate(() => {
      const state = globalThis as EngineWorker
      const trace: EngineObservation[] = []
      state.trainerUciJournal = trace
      state.Worker = class ObservedChild extends Worker {
        constructor(...args: ConstructorParameters<typeof Worker>) {
          super(...args)
          this.addEventListener('message', ({ data }: MessageEvent<string>) => {
            if (/^(id name |uciok|readyok|bestmove )/.test(data)) trace.push({ direction: 'event', value: data, time: performance.now() })
          })
        }
        postMessage(data: string) {
          trace.push({ direction: 'command', value: data, time: performance.now() })
          super.postMessage(data)
        }
      }
    })
    return () => supervisor.evaluate(() => (globalThis as EngineWorker).trainerUciJournal)
  })
}

/** Chromium observes actual engine target creation/destruction, independently of page state. */
export async function trackEngineWorkers(browser: Browser) {
  const session = await browser.newBrowserCDPSession()
  const engineTarget = (info: { url: string; type: string }) => info.type === 'worker' && /\/stockfish-(?:18|19)-lite-single\.js$/.test(info.url)
  const active = async () => (await session.send('Target.getTargets', { filter: [{ type: 'worker' }] })).targetInfos.filter(engineTarget)
  return { active, close: () => session.detach() }
}

export function expectBlind(trace: WorkerJournal) {
  expect(trace.sent.some(message => message.kind === 'evaluate')).toBe(false)
  for (const event of trace.received) expect(event).toEqual({ kind: expect.stringMatching(/^(thinking|ready)$/) })
}

export function exactResult(trace: WorkerJournal, chess: Chess) {
  const output = trace.received.filter(event => event.kind === 'result')
  expect(output).toHaveLength(1)
  const { benchmark, search } = output[0].result
  expect(benchmark.fen).toBe(chess.fen())
  const legal = chess.moves({ verbose: true }).map(move => move.lan)
  expect(search.roots).toBe(legal.length)
  expect(benchmark.moves.map(move => move.uci).sort()).toEqual(legal.sort())
  expect(benchmark.depth).toBeGreaterThan(0)
  return output[0].result
}

type Mode = 'boot-error' | 'silent' | 'boot-only' | 'score' | 'invalid'
/** Exercise the built supervisor against a real worker running a controlled UCI script. */
export async function controlEngine(context: BrowserContext, mode: () => Mode, paths: string[][] = [[]], engine: TrainerEngine = 'stockfish-18-lite') {
  const rootsByPosition = Object.fromEntries(paths.map(sans => {
    const chess = new Chess()
    const lan = sans.map(san => chess.move(san).lan)
    const position = `position startpos${lan.length ? ` moves ${lan.join(' ')}` : ''}`
    return [position, chess.moves({ verbose: true }).map(move => move.lan)]
  }))
  // Playwright on Chrome 159 misses the nested worker's initial script request.
  // Intercept the supervisor's document-owned request instead.
  const served: Mode[] = []
  const isSupervisor = ({ pathname }: URL) => pathname.startsWith('/_next/static/chunks/chess-candidate-trainer.') && pathname.endsWith('.js')
  await context.route(isSupervisor, async route => {
    const state = mode()
    const supervisor = await route.fetch()
    expect(supervisor.ok()).toBe(true)
    const engineScript = `
const rootsByPosition = ${JSON.stringify(rootsByPosition)};
const mode = ${JSON.stringify(state)};
let roots;
self.onmessage = ({ data }) => {
  if (mode === 'silent') return;
  if (data === 'uci') {
    if (mode === 'boot-error') throw new Error('Controlled engine initialization failure');
    postMessage(${JSON.stringify(`id name ${TRAINER_ENGINES[engine].version}\nuciok`)});
  }
  if (data === 'isready') postMessage('readyok');
  if (data.startsWith('position ')) roots = rootsByPosition[data];
  if (data.startsWith('go ') && mode !== 'boot-only') {
    if (!roots?.length) throw Error('Unexpected replay in test engine: ' + data);
    for (const [i, move] of roots.entries()) {
      if (mode === 'invalid' && i === roots.length - 1) break;
      postMessage('info depth 8 multipv ' + (i + 1) + ' score cp ' + (23 - i) + ' pv ' + move);
    }
    postMessage('bestmove ' + roots[0]);
  }
};`
    const install = `
self.Worker = class FixtureEngine extends self.Worker {
  constructor(url, options) {
    if (new URL(url, self.location.href).pathname !== ${JSON.stringify(TRAINER_ENGINES[engine].url)}) {
      throw new Error('Unexpected engine URL: ' + url);
    }
    super(URL.createObjectURL(new Blob([${JSON.stringify(engineScript)}], { type: 'text/javascript' })), options);
  }
};\n`
    const headers = supervisor.headers()
    delete headers['content-length']
    delete headers['content-encoding']
    delete headers.etag
    await route.fulfill({ response: supervisor, headers: { ...headers, 'cache-control': 'no-store' }, body: install + await supervisor.text() })
    served.push(state)
  })
  return served
}
