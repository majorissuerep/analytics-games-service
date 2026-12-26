import { after, NextResponse } from 'next/server'
import { Chess } from 'chess.js'
import { z } from 'zod'
import { analyseWithReckless, recklessAvailable } from '@/lib/engine/reckless'
import { presentAnalysis } from '@/lib/engine/reckless-presentation'
import { TRAINER_ENGINE, TRAINER_NODES, TRAINER_PURPOSE, TRAINER_UCI } from '@/games/chess/trainer'
import { trainerBenchmark } from '@/lib/engine/candidate-trainer'
import { analyseWithEngine } from '@/lib/engine/uci-runtime'
import { engineResponse } from '@/lib/engine/progress-response'

export const runtime = 'nodejs'
export const maxDuration = 60

const fenSchema = z.string().trim().min(10).max(100)
const analyseSchema = z.object({
  purpose: z.undefined().optional(),
  fen: fenSchema,
  multiPv: z.coerce.number().int().min(1).max(20).default(20),
  revisionId: z.enum(['reckless-local', 'builtin-stockfish-18', 'builtin-stockfish-19']).default('reckless-local'),
  moveTimeMs: z.coerce.number().int().min(100).max(10_000).default(600),
})

const trainerSchema = z.strictObject({
  purpose: z.literal(TRAINER_PURPOSE),
  fen: fenSchema,
  replay: z.strictObject({
    startFen: fenSchema,
    // A nonterminal position can have at most 99 reversible halfmoves.
    moves: z.array(z.string().regex(TRAINER_UCI)).min(1).max(99),
  }).optional(),
})
const requestSchema = z.union([trainerSchema, analyseSchema])

export async function POST(request: Request) {
  const parsed = requestSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid analyse request' }, { status: 400 })
  const input = parsed.data
  let chess: Chess
  let historyBaseFen: string | undefined
  const replay = input.purpose === TRAINER_PURPOSE ? input.replay : undefined
  try {
    chess = new Chess(input.fen)
    if (replay) {
      const played = new Chess(replay.startFen)
      historyBaseFen = played.fen()
      for (const uci of replay.moves) {
        if (played.isGameOver()) throw new Error('Game already over')
        played.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] })
      }
      if (played.fen() !== chess.fen()) throw new Error('Position does not match history')
      chess = played
    }
  } catch {
    return NextResponse.json({ error: replay ? 'Invalid position history' : 'Invalid FEN' }, { status: 400 })
  }
  if (chess.isGameOver()) return NextResponse.json({ error: 'The game is already over' }, { status: 400 })
  const legalUci = new Set(chess.moves({ verbose: true }).map(move => move.lan))
  if (legalUci.size === 0) return NextResponse.json({ error: 'No legal moves in this position' }, { status: 400 })
  if (input.purpose !== TRAINER_PURPOSE && input.revisionId === 'reckless-local' && !recklessAvailable()) return NextResponse.json({ error: 'Reckless engine binary is missing on the server' }, { status: 503 })
  try {
    return await engineResponse(request, async (onProgress, signal, onCleanup) => {
      const progress = { fen: chess.fen(), onProgress, signal, onCleanup }
      if (input.purpose === TRAINER_PURPOSE) {
        const analysis = await analyseWithEngine(TRAINER_ENGINE, {
          ...progress, nodes: TRAINER_NODES, roots: legalUci,
          history: replay?.moves, historyBaseFen,
        })
        return trainerBenchmark(chess, analysis)
      }
      const search = { ...progress, multiPv: Math.min(input.multiPv, legalUci.size), moveTimeMs: input.moveTimeMs }
      const analysis = input.revisionId === 'reckless-local' ? await analyseWithReckless(search) : await analyseWithEngine(input.revisionId, search)
      return { fen: chess.fen(), turn: chess.turn(), analysis: presentAnalysis(chess.fen(), chess.turn(), analysis, legalUci) }
    }, { retainCleanup: done => after(() => done) })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Chess analysis failed' },
      { status: 502 },
    )
  }
}
