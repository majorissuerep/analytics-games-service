import { expect, it, vi } from 'vitest'
import { TRAINER_BOOT_MS, TRAINER_ENGINES, TRAINER_GRACE_MS } from './trainer'
import { trainerRootCollector, trainerUci, type TrainerWorkerRequest } from './trainer-uci'

const request: TrainerWorkerRequest = {
  kind: 'start', config: { engine: 'stockfish-19-lite', seconds: 30 },
  fen: 'test-fen', position: 'position startpos moves e2e4 e7e6', roots: ['d2d4', 'g1f3'],
}
const line = (depth: number, rank: number, uci: string, score = 'cp 10') => `info depth ${depth} seldepth 14 multipv ${rank} score ${score} pv ${uci} a7a6`
const full = [line(8, 1, 'd2d4'), line(8, 2, 'g1f3')]
const invalid = [line(10, 1, 'd2d4'), line(9, 2, 'g1f3'), // mixed-depth
  line(11, 1, 'd2d4', 'cp 10 upperbound'), line(11, 2, 'g1f3'), // bound
  line(12, 1, 'g1f3'), line(12, 2, 'g1f3'), // duplicate
  line(13, 1, 'a2a3'), line(13, 2, 'd2d4'), // outside the legal roots
  line(14, 1, 'g1f3'), 'info depth 14 multipv 2 score cp 10 pv', // truncated
  line(15, 1, 'd2d4')]
const perfect = { depth: 8, moves: [{ uci: 'd2d4', score: { kind: 'cp', value: 10 } }, { uci: 'g1f3', score: { kind: 'cp', value: 10 } }] }

it('keeps the latest whole-depth exact batch across truncated, bounded, duplicate, illegal and mixed-depth output', () => {
  const collector = trainerRootCollector(new Set(request.roots))
  for (const raw of [line(7, 1, 'g1f3'), line(7, 2, 'd2d4'), ...full, ...invalid]) collector.add(raw)
  expect(collector.latest()).toEqual(perfect)
  for (const raw of [line(15, 2, 'g1f3', 'mate 0'), line(15, 2, 'g1f3')]) collector.add(raw)
  expect(collector.latest()).toEqual(perfect)
  const forced = trainerRootCollector(new Set(['d2d4']))
  forced.add('info depth 8 score mate 3 pv d2d4')
  expect(forced.latest()).toEqual({ depth: 8, moves: [{ uci: 'd2d4', score: { kind: 'mate', value: 3 } }] })
})

function run() {
  const send = vi.fn(), report = vi.fn()
  let now = 0
  const uci = trainerUci(request, send, report, () => now)
  const identify = () => uci.receive(`id name ${TRAINER_ENGINES[request.config.engine].version}\nuciok`)
  const boot = () => { uci.start(); identify(); now = 128; uci.receive('readyok') }
  return { send, report, uci, identify, boot, setNow: (value: number) => { now = value } }
}

it.each([true, false])('uses one private whole-root 30-second search with early Evaluate=%s', early => {
  const { send, report, uci, boot, setNow } = run()
  boot()
  expect(send.mock.calls.flat()).toEqual([
    'uci', 'ucinewgame', 'setoption name Threads value 1', 'setoption name Hash value 32',
    'setoption name Skill Level value 20', 'setoption name MultiPV value 2', 'isready',
    request.position, 'go movetime 30000',
  ])
  expect(report.mock.calls.flat()).toEqual([{ kind: 'thinking' }])
  if (early) uci.evaluate()
  uci.receive([...full, ...invalid].join('\n'))
  expect(report).toHaveBeenCalledTimes(1)
  setNow(30_129)
  uci.receive('bestmove g1f3 ponder a7a6') // Not necessarily the head of the accepted snapshot.
  if (!early) {
    expect(report.mock.calls.flat()).toEqual([{ kind: 'thinking' }, { kind: 'ready' }])
    uci.evaluate()
  }
  expect(report.mock.calls.at(-1)?.[0]).toEqual({ kind: 'result', result: {
    position: request.position, benchmark: { ...perfect, fen: request.fen },
    search: { ...request.config, build: 'stockfish.js 19.0.2', version: 'Stockfish 19 Lite WASM', elapsedMs: 30_001, roots: 2 },
  } })
  const count = report.mock.calls.length
  uci.evaluate()
  uci.receive('bestmove d2d4')
  expect(report).toHaveBeenCalledTimes(count)
})

it('turns invalid-only or over-budget output into a recoverable failure, not a score', () => {
  const empty = run()
  empty.boot()
  empty.uci.evaluate()
  empty.uci.receive([...invalid, 'bestmove g1f3'].join('\n'))
  expect(empty.report.mock.calls.at(-1)?.[0]).toEqual({ kind: 'failed', message: 'No complete ranking. Retry or try a longer budget.' })
  const late = run()
  late.boot()
  late.setNow(128 + 30_000 + TRAINER_GRACE_MS + 1)
  late.uci.receive([...full, 'bestmove d2d4'].join('\n'))
  expect(late.report.mock.calls.at(-1)?.[0]).toMatchObject({ kind: 'failed', message: expect.stringContaining('time limit') })
  late.uci.evaluate()
  expect(late.report).toHaveBeenCalledTimes(2)
})

it('refuses a misleading engine identity or one that misses the readyok deadline', () => {
  const alias = run()
  alias.uci.receive('id name Stockfish 18 Lite WASM\nuciok\nreadyok')
  expect(alias.report.mock.calls.flat()).toEqual([{ kind: 'failed', message: expect.stringContaining('could not start') }])
  expect(alias.send).not.toHaveBeenCalled()
  const slow = run()
  slow.identify()
  slow.setNow(TRAINER_BOOT_MS + 1)
  slow.uci.receive('readyok')
  expect(slow.report.mock.calls.flat()).toEqual([{ kind: 'failed', message: expect.stringContaining('could not start') }])
  expect(slow.send.mock.calls.flat().some(command => command.startsWith('go '))).toBe(false)
})
