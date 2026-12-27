import type { TrainerWorkerEvent } from './trainer-game'
import {
  compareTrainerScores, TRAINER_BOOT_MS, TRAINER_ENGINES, TRAINER_GRACE_MS,
  type TrainerBenchmark, type TrainerConfig, type TrainerResult, type TrainerScore,
} from './trainer'

export type TrainerWorkerRequest = { kind: 'start'; config: TrainerConfig; fen: string; position: string; roots: string[] }
export const TRAINER_START_ERROR = 'Engine could not start. Retry or switch engines.'
export const TRAINER_OVERRUN_ERROR = 'Search exceeded its time limit. Retry or change the budget.'

/** Keep at most one exact complete MultiPV iteration and the current batch. */
export function trainerRootCollector(roots: ReadonlySet<string>) {
  type Line = TrainerBenchmark['moves'][number]
  let batch: Line[] = [], seen = new Set<string>(), depth = 0
  let complete: Pick<TrainerBenchmark, 'depth' | 'moves'> | null = null
  function clear() { batch = []; seen = new Set(); depth = 0 }
  return {
    add(line: string) {
      if (!line.startsWith('info depth ')) return
      const rank = Number(/\bmultipv (\d+)\b/.exec(line)?.[1] ?? '1')
      const score = /\bscore (cp|mate) (-?\d+)\b/.exec(line)
      const uci = /\bpv ([a-h][1-8][a-h][1-8][qrbn]?)(?:\s|$)/.exec(line)?.[1]
      const lineDepth = Number(/^info depth (\d+)\b/.exec(line)?.[1])
      if (rank === 1) clear()
      const value = Number(score?.[2])
      if (!lineDepth || !uci || !roots.has(uci) || seen.has(uci) || !score || !Number.isSafeInteger(value) ||
          Math.abs(value) > 1_000_000 || (score[1] === 'mate' && !value) || /\b(?:upperbound|lowerbound)\b/.test(line) ||
          rank !== batch.length + 1 || (batch.length > 0 && lineDepth !== depth)) {
        clear()
        return
      }
      depth = lineDepth
      batch.push({ uci, score: { kind: score[1] as TrainerScore['kind'], value } })
      seen.add(uci)
      if (batch.length === roots.size && depth >= (complete?.depth ?? 0)) {
        // Stable sorting retains the engine's order for true score ties.
        complete = { depth, moves: batch.toSorted((a, b) => compareTrainerScores(a.score, b.score)) }
      }
    },
    latest: () => complete,
  }
}

/** Private worker protocol: no score or search-depth data leaves this until Evaluate. */
export function trainerUci(request: TrainerWorkerRequest, send: (command: string) => void, report: (event: TrainerWorkerEvent) => void, now = () => performance.now()) {
  const engine = TRAINER_ENGINES[request.config.engine]
  const roots = new Set(request.roots)
  const collect = trainerRootCollector(roots)
  const boot = now(), budget = request.config.seconds * 1000
  let stage: 'uci' | 'readyok' | 'search' | 'held' | 'done' = 'uci'
  let name = '', began = 0, evaluated = false
  let held: TrainerResult | null = null
  function fail(message: string) {
    if (stage === 'done') return
    stage = 'done'
    held = null
    report({ kind: 'failed', message })
  }
  function evaluate() {
    evaluated = true
    if (!held || stage !== 'held') return
    const result = held
    held = null
    stage = 'done'
    report({ kind: 'result', result })
  }
  function line(raw: string) {
    if (/^stockfish-error\b/.test(raw)) return fail(TRAINER_START_ERROR)
    if (stage === 'uci') {
      if (raw.startsWith('id name ')) name = raw.slice(8)
      if (raw !== 'uciok') return
      if (name !== engine.version || now() - boot > TRAINER_BOOT_MS) return fail(TRAINER_START_ERROR)
      stage = 'readyok'
      for (const option of ['ucinewgame', 'setoption name Threads value 1', 'setoption name Hash value 32', 'setoption name Skill Level value 20', `setoption name MultiPV value ${roots.size}`, 'isready']) send(option)
    } else if (stage === 'readyok') {
      if (raw !== 'readyok') return
      if (now() - boot > TRAINER_BOOT_MS) return fail(TRAINER_START_ERROR)
      stage = 'search'
      send(request.position)
      began = now()
      send(`go movetime ${budget}`)
      report({ kind: 'thinking' })
    } else if (stage === 'search') {
      if (!raw.startsWith('bestmove ')) { collect.add(raw); return }
      const elapsedMs = Math.round(now() - began)
      if (elapsedMs > budget + TRAINER_GRACE_MS) return fail(TRAINER_OVERRUN_ERROR)
      const exact = collect.latest()
      if (!exact) return fail('No complete ranking. Retry or try a longer budget.')
      held = {
        position: request.position,
        search: { ...request.config, build: engine.build, version: name, elapsedMs, roots: roots.size },
        benchmark: { fen: request.fen, ...exact },
      }
      stage = 'held'
      if (evaluated) evaluate()
      else report({ kind: 'ready' })
    }
  }
  return {
    start: () => send('uci'), evaluate, fail,
    receive: (data: string) => { for (const raw of data.split('\n')) line(raw.trim()) },
  }
}
