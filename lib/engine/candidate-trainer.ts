import type { Chess } from 'chess.js'
import { compareTrainerScores, type TrainerBenchmark, type TrainerScore } from '@/games/chess/trainer'
import type { RecklessAnalysis } from './reckless'

/** Ignore the final bestmove if it came from a truncated iteration. */
export function trainerBenchmark(chess: Chess, analysis: RecklessAnalysis): TrainerBenchmark {
  const legal = new Set(chess.moves({ verbose: true }).map(move => move.lan))
  const depth = analysis.lines[0]?.depth ?? 0
  const incomplete = 'Stockfish did not complete the full ranking. Retry scoring.'
  if (!depth || legal.size !== analysis.lines.length) throw new Error(incomplete)

  const moves = analysis.lines.map((line, index) => {
    const score: TrainerScore | null = line.mateIn !== null
      ? { kind: 'mate', value: line.mateIn }
      : line.scoreCp === null ? null : { kind: 'cp', value: line.scoreCp }
    if (line.bounded || line.depth !== depth || line.multipv !== index + 1 || !legal.delete(line.uci) ||
        !score || !Number.isSafeInteger(score.value) || (score.kind === 'mate' && !score.value)) throw new Error(incomplete)
    return { uci: line.uci, score }
  })
  // Use the engine's order to break ties, including at the top-five cutoff.
  return { fen: chess.fen(), depth, moves: moves.sort((a, b) => compareTrainerScores(a.score, b.score)) }
}
