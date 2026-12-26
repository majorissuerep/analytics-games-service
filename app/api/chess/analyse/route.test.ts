import { Chess } from 'chess.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/server', async importOriginal => ({ ...await importOriginal<typeof import('next/server')>(), after: vi.fn() }))

vi.mock('@/lib/engine/reckless', () => ({
  recklessAvailable: vi.fn(() => true),
  analyseWithReckless: vi.fn(async () => ({
    bestMove: 'd2d4',
    lines: [
      { multipv: 1, uci: 'd2d4', scoreCp: 34, mateIn: null, bounded: false, depth: 19, pv: ['d2d4', 'd7d5'] },
      { multipv: 2, uci: 'e2e4', scoreCp: 28, mateIn: null, bounded: false, depth: 19, pv: ['e2e4'] },
    ],
  })),
}))

vi.mock('@/lib/engine/uci-runtime', () => ({ analyseWithEngine: vi.fn() }))

import { after } from 'next/server'
import { POST } from './route'
import { analyseWithReckless, recklessAvailable } from '@/lib/engine/reckless'
import { analyseWithEngine } from '@/lib/engine/uci-runtime'
import { TRAINER_ENGINE, TRAINER_PURPOSE } from '@/games/chess/trainer'

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
const MATED_FEN = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3'

function post(body: unknown, init?: RequestInit) {
  return POST(new Request('http://localhost/api/chess/analyse', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...init,
  }))
}

describe('POST /api/chess/analyse', () => {
  beforeEach(() => {
    vi.mocked(after).mockClear()
    vi.mocked(analyseWithReckless).mockClear()
    vi.mocked(recklessAvailable).mockReturnValue(true)
  })

  it('returns SAN lines, deltas, and balance for a legal position', async () => {
    const response = await post({ fen: START_FEN, multiPv: 2, moveTimeMs: 300 })
    expect(response.status).toBe(200)
    const body = await response.json() as {
      turn: string
      analysis: { balanceLabel: string; lines: Array<{ san: string; deltaCp: number | null; scoreLabel: string }> }
    }
    expect(body.turn).toBe('w')
    expect(body.analysis.balanceLabel).toBe('White +0.34')
    expect(body.analysis.lines[0]).toMatchObject({ san: 'd4', deltaCp: 0, scoreLabel: '+0.34' })
    expect(body.analysis.lines[1]).toMatchObject({ san: 'e4', deltaCp: 6 })
    expect(analyseWithReckless).toHaveBeenCalledWith(expect.objectContaining({ fen: START_FEN, multiPv: 2, moveTimeMs: 300 }))
  })

  it('rejects malformed bodies, invalid FENs, and finished games', async () => {
    expect((await post({ fen: 'nope' })).status).toBe(400)
    expect((await post({ fen: 'not a fen at all' })).status).toBe(400)
    expect((await post({ fen: START_FEN, multiPv: 99 })).status).toBe(400)
    expect((await post({ fen: MATED_FEN })).status).toBe(400)
  })

  it('reports 503 when the binary is missing and 502 when the search fails', async () => {
    vi.mocked(recklessAvailable).mockReturnValue(false)
    expect((await post({ fen: START_FEN })).status).toBe(503)
    vi.mocked(recklessAvailable).mockReturnValue(true)
    vi.mocked(analyseWithReckless).mockRejectedValueOnce(new Error('Reckless exited unexpectedly (code null).'))
    const response = await post({ fen: START_FEN })
    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({ error: 'Reckless exited unexpectedly (code null).' })
  })
})


describe('candidate trainer analysis', () => {
  const puzzle = new Chess('r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1')
  const lines = (board: Chess) => board.moves({ verbose: true }).map((move, index) => ({
    multipv: index + 1, uci: move.lan, scoreCp: -10 - index, mateIn: null, bounded: false, depth: 7, pv: [move.lan],
  }))

  beforeEach(() => {
    vi.mocked(after).mockClear()
    vi.mocked(analyseWithEngine).mockReset()
  })

  it('uses a fixed all-root budget and keeps scores from Black’s perspective with validated history', async () => {
    const start = new Chess(), chess = new Chess()
    chess.move('Nf3')
    const list = lines(chess)
    vi.mocked(analyseWithEngine).mockResolvedValueOnce({ bestMove: list.at(-1)!.uci, lines: list })
    const replay = { startFen: start.fen(), moves: ['g1f3'] }
    const response = await post({ purpose: TRAINER_PURPOSE, fen: chess.fen(), replay })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ fen: chess.fen(), depth: 7, moves: list.map(line => ({ uci: line.uci, score: { kind: 'cp', value: line.scoreCp } })) })
    expect(analyseWithEngine).toHaveBeenCalledExactlyOnceWith(TRAINER_ENGINE, expect.objectContaining({
      fen: chess.fen(), nodes: 200_000, roots: new Set(list.map(line => line.uci)), historyBaseFen: start.fen(), history: replay.moves,
    }))
  })

  it('fails atomically on incomplete, bounded, mixed-depth, duplicate or illegal output', async () => {
    const list = lines(puzzle)
    expect(list).toHaveLength(48)
    const [first, ...rest] = list
    for (const invalid of [list.slice(0, 20), [{ ...first, depth: 8 }, ...rest], [{ ...first, bounded: true }, ...rest], [{ ...first, uci: rest[0].uci }, ...rest], [{ ...first, uci: 'g1h3' }, ...rest]]) {
      vi.mocked(analyseWithEngine).mockResolvedValueOnce({ bestMove: first.uci, lines: invalid })
      const response = await post({ purpose: TRAINER_PURPOSE, fen: puzzle.fen() })
      expect(response.status).toBe(502)
      expect(await response.json()).not.toHaveProperty('moves')
    }
  })

  it('rejects mismatched/illegal replay, caller budget overrides and a draw through repetition before searching', async () => {
    const chess = new Chess()
    const repetition = ['g1f3', 'g8f6', 'f3g1', 'f6g8', 'g1f3', 'g8f6', 'f3g1', 'f6g8']
    for (const uci of repetition) chess.move({ from: uci.slice(0, 2), to: uci.slice(2) })
    for (const input of [
      { fen: START_FEN, nodes: 1 }, { fen: MATED_FEN }, { fen: START_FEN, replay: { startFen: START_FEN, moves: ['g1f3'] } },
      { fen: START_FEN, replay: { startFen: START_FEN, moves: ['a8a1'] } },
      { fen: chess.fen(), replay: { startFen: START_FEN, moves: repetition } },
    ]) expect((await post({ purpose: TRAINER_PURPOSE, ...input })).status).toBe(400)
    expect(analyseWithEngine).not.toHaveBeenCalled()
  })

  it('forwards a streamed trainer disconnect and retains cleanup after response and scoring have stopped', async () => {
    const disconnect = new AbortController()
    let release!: () => void
    const drained = new Promise<void>(resolve => { release = resolve })
    let engineSignal!: AbortSignal
    vi.mocked(analyseWithEngine).mockImplementationOnce(async (_, input) => {
      expect(after).toHaveBeenCalledOnce()
      engineSignal = input.signal!
      input.onCleanup!(drained)
      await new Promise(resolve => engineSignal.addEventListener('abort', resolve, { once: true }))
      throw new Error('request canceled')
    })
    const response = await post({ purpose: TRAINER_PURPOSE, fen: puzzle.fen() }, {
      signal: disconnect.signal, headers: { accept: 'text/event-stream' },
    })
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    expect(engineSignal.aborted).toBe(false)
    disconnect.abort()
    expect(engineSignal.aborted).toBe(true)
    expect(await response.text()).not.toMatch(/event: (result|error)/)
    const retained = (vi.mocked(after).mock.calls[0][0] as () => Promise<void>)()
    let finished = false
    void retained.then(() => { finished = true })
    for (let i = 0; i < 5; i++) await Promise.resolve()
    expect(finished).toBe(false)
    release()
    await retained
    expect(finished).toBe(true)
  })
})

describe('analysis route provider retention adapter', () => {
  it('registers Next after before work and forwards the true cleanup lifetime', async () => {
    let release!: () => void
    const cleanup = new Promise<void>(resolve => { release = resolve })
    vi.mocked(analyseWithReckless).mockImplementationOnce(async input => {
      expect(after).toHaveBeenCalledOnce()
      expect(input.signal).toBeInstanceOf(AbortSignal)
      expect(input.onCleanup).toBeTypeOf('function')
      input.onCleanup!(cleanup)
      throw new Error('caller canceled before drain')
    })
    vi.mocked(after).mockClear()
    const response = await post({ fen: START_FEN })
    expect(response.status).toBe(502)
    const retained = (vi.mocked(after).mock.calls[0][0] as () => Promise<void>)()
    let finished = false
    void retained.then(() => { finished = true })
    for (let i = 0; i < 5; i++) await Promise.resolve()
    expect(finished).toBe(false)
    release()
    await retained
    expect(finished).toBe(true)
  })
})
