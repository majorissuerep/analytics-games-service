import { expect, it } from 'vitest'
import { startTrainer, trainerPath, trainerReducer, type TrainerAction, type TrainerWorkerEvent } from './trainer-game'
import { DEFAULT_TRAINER_CONFIG, TRAINER_ENGINES, type TrainerResult } from './trainer'

type State = ReturnType<typeof startTrainer>
const root = () => startTrainer({ ...DEFAULT_TRAINER_CONFIG, seconds: 1 })
const reduce = (state: State, ...actions: TrainerAction[]) => actions.reduce(trainerReducer, state)
const add = (state: State, ...sans: string[]) => reduce(state, ...sans.map(san => ({ type: 'add' as const, uci: state.current.legal.find(move => move.san === san)!.lan })))
const signal = (state: State, event: TrainerWorkerEvent, generation = state.generation) => reduce(state, { type: 'worker', generation, event })
const next = (state: State) => reduce(state, { type: 'next', id: state.current.branch.id })
const path = (state: State) => trainerPath(state.current.branch).join(' ')
const queue = (state: State) => state.pending.map(branch => trainerPath(branch).join(' '))

function result(state: State): TrainerResult {
  const { position, legal, chess } = state.current
  const { build, version } = TRAINER_ENGINES[state.config.engine]
  return {
    position, search: { ...state.config, build, version, elapsedMs: state.config.seconds * 1000 + 1, roots: legal.length },
    benchmark: { fen: chess.fen(), depth: 10, moves: legal.map((move, i) => ({ uci: move.lan, score: { kind: 'cp', value: 200 - i } })) },
  }
}
const score = (state: State) => signal(reduce(state, { type: 'evaluate' }), { kind: 'result', result: result(state) })

it('starts on White and caps noncommitting picks at 10; evaluates once, then appends final edits behind siblings', () => {
  const initial = root()
  expect(initial.current.chess.turn()).toBe('w')
  const ten = add(initial, ...initial.current.legal.slice(0, 11).map(move => move.san))
  expect(ten.draft).toHaveLength(10)
  expect(score(ten).record).toMatchObject({ grade: { ranked: expect.arrayContaining([{ ...result(ten).benchmark.moves[0], rank: 1, san: initial.current.legal[0].san, loss: { kind: 'cp', cp: 0 } }]) } })
  const draft = add(initial, 'e4', 'd4', 'c4', 'Nf3', 'e4')
  expect(reduce(draft, { type: 'add', uci: 'e2e5' })).toBe(draft)
  expect(draft.current.chess.fen()).toBe(initial.current.chess.fen())
  expect(draft.current.chess.history()).toEqual([])
  const scored = score(draft)
  let edited = add(reduce(scored, { type: 'remove', uci: 'g1f3' }), 'Nc3', 'Nf3')
  edited = reduce(edited, { type: 'remove', uci: 'b1c3' }, { type: 'reorder', uci: 'e2e4', by: 1 }, { type: 'reorder', uci: 'e2e4', by: -1 })
  expect(edited.record).toBe(scored.record)
  expect(score(edited)).toBe(edited)
  const e4 = next(edited)
  expect(path(e4)).toBe('e4')
  expect(e4.current.chess.turn()).toBe('b')
  expect(e4.current.position).toBe('position startpos moves e2e4')
  expect(queue(e4)).toEqual(['d4', 'c4', 'Nf3'])
  expect(reduce(e4, { type: 'next', id: 0 })).toBe(e4)
  const d4 = next(score(add(e4, 'e6', 'd6')))
  expect(path(d4)).toBe('d4')
  expect(queue(d4)).toEqual(['c4', 'Nf3', 'e4 e6', 'e4 d6'])
  expect(d4.records.map(record => [record.path, record.turn])).toEqual([['Start position', 'w'], ['e4', 'b']])
})

it('restores blind editing on reconfiguration; bounded recovery and cancel preserve draft and backlog', () => {
  const opening = next(score(add(root(), 'e4', 'd4')))
  const error = { kind: 'failed', message: 'Engine startup timed out' } as const
  const failed = signal(opening, error)
  expect(failed.draft).toEqual([])
  const retried = reduce(failed, { type: 'retry' })
  expect(retried.generation).toBe(failed.generation + 1)
  const beforeEvaluate = signal(add(retried, 'e6', 'd6'), error)
  const lock = reduce(beforeEvaluate, { type: 'evaluate' })
  expect(lock).toMatchObject({ locked: { picks: ['e7e6', 'd7d6'] }, run: error })
  expect(add(lock, 'c5')).toBe(lock)
  const retryLock = reduce(lock, { type: 'retry' })
  expect(retryLock.locked).toBe(lock.locked)
  expect(retryLock.pending).toBe(lock.pending)
  for (const stale of [error, { kind: 'thinking' } as const, { kind: 'ready' } as const, { kind: 'result', result: result(lock) } as const]) {
    expect(signal(retryLock, stale, lock.generation)).toBe(retryLock)
  }
  const cancel = signal(retryLock, { kind: 'failed', message: 'Search canceled' })
  const replacement = { ...cancel.config, seconds: 12, engine: 'stockfish-19-lite' as const }
  const unlocked = reduce(cancel, { type: 'configure', config: replacement })
  expect(unlocked).toMatchObject({ config: replacement, locked: null, draft: lock.draft, pending: lock.pending })
  expect(signal(unlocked, { kind: 'result', result: result(unlocked) })).toBe(unlocked)
  const otherwiseValid = result(unlocked)
  const wrongPath = signal(reduce(unlocked, { type: 'evaluate' }), { kind: 'result', result: { ...otherwiseValid, position: 'position startpos' } })
  expect(wrongPath.run.kind).toBe('failed')
  expect(wrongPath.records).toBe(opening.records)
  const skip = reduce(wrongPath, { type: 'skip' })
  expect(reduce(skip, { type: 'skip' })).toBe(skip)
  expect(skip).toMatchObject({ current: unlocked.current, draft: lock.draft, pending: lock.pending, record: { kind: 'skipped', path: 'e4' } })
  expect(path(next(skip))).toBe('d4')
})

it('retains board and session on an empty queue; an empty edit still progresses to an older sibling', () => {
  const e4 = next(score(add(root(), 'e4', 'd4')))
  const d4 = next(reduce(score(add(e4, 'e6')), { type: 'remove', uci: 'e7e6' }))
  expect(path(d4)).toBe('d4')
  expect(queue(d4)).toEqual([])
  const scored = score(add(d4, 'd5'))
  const completed = next(reduce(scored, { type: 'remove', uci: 'd7d5' }))
  expect(completed).toMatchObject({ complete: true, records: scored.records, current: scored.current, run: { kind: 'idle' } })
  expect(next(completed)).toBe(completed)
  expect(root().records).toEqual([])
})

it('keeps distinct same-FEN histories in the engine command, scores and terminal replay', () => {
  const repetition = ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1', 'Ng8']
  const detour = ['Nc3', 'Nf6', 'Nb5', 'Ng8', 'Nc3', 'Nf6', 'Nb1', 'Ng8']
  let state = next(score(add(root(), repetition[0], detour[0])))
  let left: State | undefined, right: State | undefined
  while (!state.current.terminal) {
    const moves = trainerPath(state.current.branch)
    if (moves.length === 8) break
    const line = moves[0] === 'Nf3' ? repetition : detour
    state = score(add(state, line[moves.length]))
    if (moves.length === 7) { if (line === repetition) left = state; else right = state }
    state = next(state)
  }
  expect(left!.current.chess.fen()).toBe(right!.current.chess.fen())
  expect(left!.current.position).toBe('position startpos moves g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1')
  expect(right!.current.position).toBe('position startpos moves b1c3 g8f6 c3b5 f6g8 b5c3 g8f6 c3b1')
  expect(left!.record?.id).not.toBe(right!.record?.id)
  expect(left!.record?.path).not.toBe(right!.record?.path)
  expect(left!.record?.turn).toBe('b')
  expect(state.current).toMatchObject({ terminal: true, legal: [] })
  expect(state.current.chess.isThreefoldRepetition()).toBe(true)
  expect(state.run.kind).toBe('idle')
  const other = next(state)
  expect(other.current.chess.fen()).toBe(state.current.chess.fen())
  expect(other.current.chess.isThreefoldRepetition()).toBe(false)
  expect(other.current.terminal).toBe(false)
  expect(other.run.kind).toBe('active')
})

it('replays en passant, castling and underpromotion from their unchanged parent', () => {
  const sequence = (sans: string[]) => sans.reduce((state, san) => next(score(add(state, san))), root())
  const ep = sequence(['e4', 'a6', 'e5', 'd5'])
  expect(ep.current.chess.fen().split(' ')[3]).toBe('d6')
  const epChild = next(score(add(ep, 'exd6')))
  expect(ep.current.chess.get('d5')?.type).toBe('p')
  expect(epChild.current.chess.get('d5')).toBeUndefined()
  expect(epChild.current.chess.get('d6')).toEqual({ type: 'p', color: 'w' })
  expect(epChild.current.chess.history({ verbose: true }).at(-1)?.isEnPassant()).toBe(true)
  const castle = sequence(['e4', 'e5', 'Nf3', 'Nc6', 'Be2', 'Nf6'])
  const castleChild = next(score(add(castle, 'O-O')))
  expect(castle.current.chess.getCastlingRights('w').k).toBe(true)
  expect(castleChild.current.chess.getCastlingRights('w').k).toBe(false)
  expect(castleChild.current.chess.get('f1')?.type).toBe('r')
  const promotion = startTrainer(DEFAULT_TRAINER_CONFIG, '4k3/P7/8/8/8/8/8/4K3 w - - 0 1')
  const knightFirst = add(promotion, 'a8=N', 'a8=R+', 'a8=B', 'a8=Q+')
  expect(knightFirst.draft).toEqual(['a7a8n', 'a7a8r', 'a7a8b', 'a7a8q'])
  const promoted = next(score(knightFirst))
  expect(promoted.current.chess.get('a8')?.type).toBe('n')
  expect(promoted.current.position).toBe('position fen 4k3/P7/8/8/8/8/8/4K3 w - - 0 1 moves a7a8n')
  expect(promoted.current.terminal).toBe(true)
  expect(next(promoted).current.chess.get('a8')?.type).toBe('r')
})

it('grades a single forced reply, then opens a real mate without searching it', () => {
  const sans = ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'd6', 'Nc3', 'Bg4', 'Nxe5', 'Bxd1', 'Bxf7+']
  const forced = sans.reduce((state, san) => next(score(add(state, san))), root())
  expect(forced.current.legal.map(move => move.san)).toEqual(['Ke7'])
  const reply = score(add(forced, 'Ke7'))
  expect(reply.record).toMatchObject({ kind: 'scored', turn: 'b', grade: { hits: 1, foundBest: true, ndcg: 1 }, search: { roots: 1 } })
  const mate = next(score(add(next(reply), 'Nd5#')))
  expect(mate.current.chess.isCheckmate()).toBe(true)
  expect(path(mate)).toBe([...sans, 'Ke7', 'Nd5#'].join(' '))
  expect(mate.run.kind).toBe('idle')
  expect(next(mate).complete).toBe(true)
})
