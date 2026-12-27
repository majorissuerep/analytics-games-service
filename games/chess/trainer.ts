import type { Chess, Color } from 'chess.js'

export const TRAINER_ENGINES = {
  'stockfish-18-lite': { label: 'Stockfish 18 Lite', version: 'Stockfish 18 Lite WASM', build: 'stockfish.js 18.0.8', url: '/vendor/stockfish/stockfish-18-lite-single.js' },
  'stockfish-19-lite': { label: 'Stockfish 19 Lite', version: 'Stockfish 19 Lite WASM', build: 'stockfish.js 19.0.2', url: '/vendor/stockfish/stockfish-19-lite-single.js' },
} as const
export type TrainerEngine = keyof typeof TRAINER_ENGINES
export type TrainerConfig = { engine: TrainerEngine; seconds: number }
export const DEFAULT_TRAINER_CONFIG: TrainerConfig = { engine: 'stockfish-18-lite', seconds: 3 }
export const TRAINER_MAX_SECONDS = 30
export const TRAINER_BOOT_MS = 20_000
export const TRAINER_GRACE_MS = 3_000
export const TRAINER_MAX_CANDIDATES = 10
export const TRAINER_THRESHOLDS_CP = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100] as const

export type TrainerScore = { kind: 'cp' | 'mate'; value: number }
export type TrainerBenchmark = { fen: string; depth: number; moves: { uci: string; score: TrainerScore }[] }
export type TrainerSearchInfo = TrainerConfig & { build: string; version: string; elapsedMs: number; roots: number }
export type TrainerResult = { position: string; search: TrainerSearchInfo; benchmark: TrainerBenchmark }
export type TrainerLoss = { kind: 'cp'; cp: number } | { kind: 'same-mate' | 'slower-mate' | 'missed-mate' | 'allows-mate' | 'mated-sooner' }
type RatedMove = TrainerBenchmark['moves'][number] & { san: string; rank: number; loss: TrainerLoss }

export type TrainerGrade = {
  turn: Color
  depth: number
  top: RatedMove[]
  ranked: RatedMove[]
  bestCandidate: RatedMove
  hits: number
  ndcg: number
  foundBest: boolean
}

export type TrainerRecord = { id: number; path: string; turn: Color } & (
  { kind: 'scored'; grade: TrainerGrade; search: TrainerSearchInfo } | { kind: 'skipped' }
)

type ScoredRecord = Extract<TrainerRecord, { kind: 'scored' }>

export function validTrainerConfig(config: TrainerConfig) {
  return Object.hasOwn(TRAINER_ENGINES, config.engine) && Number.isInteger(config.seconds) && config.seconds >= 1 && config.seconds <= TRAINER_MAX_SECONDS
}

// Lower winning mate distance is better; when losing, delay the mate.
export function compareTrainerScores(a: TrainerScore, b: TrainerScore) {
  const band = (score: TrainerScore) => score.kind === 'cp' ? 0 : Math.sign(score.value)
  return band(b) - band(a) || (a.kind === 'mate' ? a.value - b.value : b.value - a.value)
}

function lossFrom(best: TrainerScore, move: TrainerScore): TrainerLoss {
  if (best.kind === 'cp' && move.kind === 'cp') return { kind: 'cp', cp: best.value - move.value }
  if (best.kind === 'mate' && move.kind === 'mate' && best.value === move.value) return { kind: 'same-mate' }
  if (best.kind === 'mate' && best.value > 0) return { kind: move.kind === 'mate' && move.value > 0 ? 'slower-mate' : 'missed-mate' }
  return { kind: best.kind === 'cp' ? 'allows-mate' : 'mated-sooner' }
}

function within(loss: TrainerLoss, cp: number) {
  return loss.kind === 'same-mate' || (loss.kind === 'cp' && loss.cp <= cp)
}

function isScore(score: unknown): score is TrainerScore {
  if (!score || typeof score !== 'object' || !('kind' in score) || !('value' in score)) return false
  return typeof score.value === 'number' && Number.isInteger(score.value) && Math.abs(score.value) <= 1_000_000 &&
    (score.kind === 'cp' || (score.kind === 'mate' && score.value !== 0))
}

/** A grade is atomic: stale/partial/illegal benchmarks never contribute to the session. */
export function gradeTrainerPosition(chess: Chess, picks: readonly string[], response: unknown): TrainerGrade {
  const legal = new Map(chess.moves({ verbose: true }).map(move => [move.lan, move.san]))
  const size = picks.length
  if (chess.isGameOver() || size < 1 || size > Math.min(TRAINER_MAX_CANDIDATES, legal.size) || new Set(picks).size !== size || picks.some(uci => !legal.has(uci))) {
    throw new Error('Rank one to ten distinct legal moves before evaluating.')
  }
  const invalid = 'No complete ranking. Retry or try a longer budget.'
  const benchmark = response as Partial<TrainerBenchmark> | null
  if (benchmark?.fen !== chess.fen() || !Number.isInteger(benchmark.depth) || !benchmark.depth || benchmark.depth < 1 ||
      !Array.isArray(benchmark.moves) || benchmark.moves.length !== legal.size) throw new Error(invalid)

  const rated = new Map<string, RatedMove>()
  let previous: TrainerScore | undefined
  let best: TrainerScore | undefined
  for (const [index, move] of benchmark.moves.entries()) {
    if (!move || !legal.has(move.uci) || rated.has(move.uci) || !isScore(move.score) ||
        (previous && compareTrainerScores(previous, move.score) > 0)) throw new Error(invalid)
    best ??= move.score
    rated.set(move.uci, { ...move, san: legal.get(move.uci)!, rank: index + 1, loss: lossFrom(best, move.score) })
    previous = move.score
  }
  const top = [...rated.values()].slice(0, size)
  const ranked = picks.map(uci => rated.get(uci)!)
  const relevance = (engineRank: number) => Math.max(0, size - engineRank + 1)
  const dcg = (moves: RatedMove[]) => moves.reduce((sum, move, index) => sum + relevance(move.rank) / Math.log2(index + 2), 0)
  return {
    turn: chess.turn(), depth: benchmark.depth, top, ranked,
    bestCandidate: ranked.reduce((best, move) => move.rank < best.rank ? move : best),
    hits: ranked.filter(move => move.rank <= size).length,
    ndcg: dcg(ranked) / dcg(top),
    foundBest: ranked.some(move => move.rank === 1),
  }
}

function summarizeCohort(records: ScoredRecord[]) {
  const grades = records.map(record => record.grade)
  const positions = grades.length
  const candidates = grades.reduce((total, grade) => total + grade.ranked.length, 0)
  return {
    positions, candidates,
    bestFirst: grades.filter(grade => grade.ranked[0].rank === 1).length,
    bestFound: grades.filter(grade => grade.foundBest).length,
    ndcg: positions ? grades.reduce((total, grade) => total + grade.ndcg, 0) / positions : null,
    recall: positions ? grades.reduce((total, grade) => total + grade.hits / grade.top.length, 0) / positions : null,
    thresholds: TRAINER_THRESHOLDS_CP.map(cp => ({
      cp,
      first: grades.filter(grade => within(grade.ranked[0].loss, cp)).length,
      best: grades.filter(grade => within(grade.bestCandidate.loss, cp)).length,
      all: grades.reduce((sum, grade) => sum + grade.ranked.filter(move => within(move.loss, cp)).length, 0),
    })),
  }
}

export function summarizeTrainerSession(records: readonly TrainerRecord[]) {
  const groups = new Map<string, ScoredRecord[]>()
  let positions = 0, candidates = 0
  for (const record of records) {
    if (record.kind !== 'scored') continue
    const { engine, build, version, seconds } = record.search
    const size = record.grade.ranked.length
    const key = JSON.stringify([engine, build, version, seconds, size])
    const group = groups.get(key) ?? []
    group.push(record)
    groups.set(key, group)
    positions += 1
    candidates += size
  }
  return {
    positions, candidates, skipped: records.length - positions,
    empty: summarizeCohort([]),
    cohorts: [...groups].map(([key, group]) => ({
      key, search: group[0].search, size: group[0].grade.ranked.length, ...summarizeCohort(group),
    })),
  }
}
