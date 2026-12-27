import { Chess, DEFAULT_POSITION, type Move } from 'chess.js'
import {
  gradeTrainerPosition, TRAINER_ENGINES, TRAINER_GRACE_MS, TRAINER_MAX_CANDIDATES, validTrainerConfig,
  type TrainerConfig, type TrainerRecord, type TrainerResult,
} from './trainer'

type BranchMove = Pick<Move, 'lan' | 'san' | 'from' | 'to'>
export type TrainerBranch = { id: number } & (
  { parent: null; fen: string } | { parent: TrainerBranch; move: BranchMove }
)

function replay(branch: TrainerBranch) {
  const moves: BranchMove[] = []
  let root = branch
  while (root.parent !== null) {
    moves.push(root.move)
    root = root.parent
  }
  return { base: root.fen, moves: moves.reverse() }
}

export function trainerPath(branch: TrainerBranch) {
  return replay(branch).moves.map(move => move.san)
}

function openBranch(branch: TrainerBranch) {
  const { base, moves } = replay(branch)
  const chess = new Chess(base)
  for (const { from, to, lan } of moves) chess.move({ from, to, promotion: lan[4] })
  const terminal = chess.isGameOver()
  // FEN alone loses repetition. Each queued node replays from its own root.
  const position = `position ${base === DEFAULT_POSITION ? 'startpos' : `fen ${base}`}${moves.length ? ` moves ${moves.map(move => move.lan).join(' ')}` : ''}`
  return { branch, chess, position, terminal, legal: terminal ? [] : chess.moves({ verbose: true }) }
}

type Run = { kind: 'active'; stage: 'starting' | 'thinking' | 'ready' } | { kind: 'failed'; message: string } | { kind: 'idle' }
const starting: Run = { kind: 'active', stage: 'starting' }

type TrainerState = {
  current: ReturnType<typeof openBranch>
  pending: TrainerBranch[]
  nextId: number
  complete: boolean
  draft: string[]
  config: TrainerConfig
  locked: { picks: string[]; config: TrainerConfig } | null
  record: TrainerRecord | null
  records: TrainerRecord[]
  generation: number
  run: Run
}

export function startTrainer(config: TrainerConfig, fen = DEFAULT_POSITION): TrainerState {
  const current = openBranch({ id: 0, parent: null, fen })
  return {
    current, pending: [], nextId: 1, complete: false, draft: [], config, locked: null,
    record: null, records: [], generation: 1, run: current.terminal ? { kind: 'idle' } : starting,
  }
}

export type TrainerWorkerEvent =
  | { kind: 'thinking' | 'ready' }
  | { kind: 'failed'; message: string }
  | { kind: 'result'; result: TrainerResult }

export type TrainerAction =
  | { type: 'add' | 'remove'; uci: string }
  | { type: 'reorder'; uci: string; by: -1 | 1 }
  | { type: 'configure'; config: TrainerConfig }
  | { type: 'evaluate' | 'retry' | 'skip' }
  | { type: 'next'; id: number }
  | { type: 'worker'; generation: number; event: TrainerWorkerEvent }

export function trainerCanEdit(state: TrainerState) {
  return !state.locked && !state.complete && !state.current.terminal
}

export function trainerCanAdvance(state: TrainerState) {
  return !state.complete && (state.record !== null || state.current.terminal)
}

function save(state: TrainerState, record: TrainerRecord): TrainerState {
  return { ...state, record, records: [...state.records, record], locked: null, run: { kind: 'idle' } }
}

function visit(state: TrainerState) {
  return { id: state.current.branch.id, path: trainerPath(state.current.branch).join(' / ') || 'Start position', turn: state.current.chess.turn() }
}

export function trainerReducer(state: TrainerState, action: TrainerAction): TrainerState {
  switch (action.type) {
    case 'add': {
      if (!trainerCanEdit(state) || state.draft.length >= TRAINER_MAX_CANDIDATES || state.draft.includes(action.uci) ||
          !state.current.legal.some(move => move.lan === action.uci)) return state
      return { ...state, draft: [...state.draft, action.uci] }
    }
    case 'remove':
      return trainerCanEdit(state) ? { ...state, draft: state.draft.filter(uci => uci !== action.uci) } : state
    case 'reorder': {
      if (!trainerCanEdit(state)) return state
      const from = state.draft.indexOf(action.uci), to = from + action.by
      if (from < 0 || to < 0 || to >= state.draft.length) return state
      const draft = [...state.draft]
      ;[draft[from], draft[to]] = [draft[to], draft[from]]
      return { ...state, draft }
    }
    case 'configure': {
      const { config } = action
      if (!validTrainerConfig(config) || (state.config.engine === config.engine && state.config.seconds === config.seconds) ||
          (state.locked && state.run.kind === 'active')) return state
      if (state.record || state.complete || state.current.terminal) return { ...state, config }
      return { ...state, config, locked: null, generation: state.generation + 1, run: starting }
    }
    case 'evaluate':
      if (!trainerCanEdit(state) || state.record || !state.draft.length || state.run.kind === 'idle') return state
      return { ...state, locked: { picks: state.draft, config: state.config } }
    case 'retry':
      return state.run.kind === 'failed' ? { ...state, generation: state.generation + 1, run: starting } : state
    case 'skip':
      return state.run.kind === 'failed' && state.locked ? save(state, { ...visit(state), kind: 'skipped' }) : state
    case 'next': {
      if (action.id !== state.current.branch.id || !trainerCanAdvance(state)) return state
      // Each child gets the same unchanged parent, never the previous sibling.
      const legal = new Map(state.current.legal.map(move => [move.lan, move]))
      const children: TrainerBranch[] = state.draft.map((uci, index) => ({
        id: state.nextId + index, parent: state.current.branch, move: legal.get(uci)!,
      }))
      const [branch, ...pending] = [...state.pending, ...children]
      if (!branch) return { ...state, complete: true }
      const current = openBranch(branch)
      return {
        ...state, current, pending, nextId: state.nextId + children.length, draft: [], locked: null, record: null,
        generation: state.generation + 1, run: current.terminal ? { kind: 'idle' } : starting,
      }
    }
    case 'worker': {
      if (action.generation !== state.generation || state.run.kind !== 'active') return state
      const event = action.event
      if (event.kind === 'ready' || event.kind === 'thinking') return { ...state, run: { kind: 'active', stage: event.kind } }
      if (event.kind === 'failed') return { ...state, run: event }
      if (event.kind !== 'result' || !state.locked) return state
      const { config, picks } = state.locked
      try {
        const { benchmark, search, position } = event.result
        const engine = TRAINER_ENGINES[config.engine]
        if (position !== state.current.position || search.engine !== config.engine || search.seconds !== config.seconds ||
            search.version !== engine.version || search.build !== engine.build || search.roots !== state.current.legal.length ||
            !Number.isInteger(search.elapsedMs) || search.elapsedMs < 0 || search.elapsedMs > config.seconds * 1000 + TRAINER_GRACE_MS) {
          throw new Error('Unexpected engine result. Retry this position.')
        }
        return save(state, { ...visit(state), kind: 'scored', search, grade: gradeTrainerPosition(state.current.chess, picks, benchmark) })
      } catch (error) {
        return { ...state, run: { kind: 'failed', message: error instanceof Error ? error.message : 'Scoring failed. Retry this position.' } }
      }
    }
  }
}
