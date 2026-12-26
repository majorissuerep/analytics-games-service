import type { Chess, Color } from 'chess.js'

export const TRAINER_PURPOSE = 'candidate-trainer'
export const TRAINER_ENGINE = 'builtin-stockfish-18'
export const TRAINER_ENGINE_LABEL = 'Stockfish 18 Lite'
export const TRAINER_NODES = 200_000
export const TRAINER_MAX_CANDIDATES = 5
export const TRAINER_THRESHOLDS_CP = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100] as const
export const TRAINER_UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/

export type TrainerScore = { kind: 'cp' | 'mate'; value: number }
export type TrainerBenchmark = { fen: string; depth: number; moves: { uci: string; score: TrainerScore }[] }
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

export type TrainerRecord = { ply: number } & ({ kind: 'scored'; grade: TrainerGrade } | { kind: 'skipped' })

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
  const size = Math.min(TRAINER_MAX_CANDIDATES, legal.size)
  if (chess.isGameOver() || !size || picks.length !== size || new Set(picks).size !== size || picks.some(uci => !legal.has(uci))) {
    throw new Error('Rank each required legal move before submitting.')
  }
  const invalid = 'Stockfish did not return a complete score for this position. Retry scoring.'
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

export function summarizeTrainerSession(records: readonly TrainerRecord[]) {
  const grades = records.flatMap(record => record.kind === 'scored' ? [record.grade] : [])
  const positions = grades.length
  const candidates = grades.reduce((total, grade) => total + grade.ranked.length, 0)
  return {
    positions,
    candidates,
    skipped: records.length - positions,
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
