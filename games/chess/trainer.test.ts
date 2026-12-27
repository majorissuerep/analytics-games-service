import { Chess } from 'chess.js'
import { describe, expect, it } from 'vitest'
import {
  compareTrainerScores, gradeTrainerPosition, summarizeTrainerSession, TRAINER_ENGINES,
  type TrainerBenchmark, type TrainerRecord, type TrainerScore,
} from './trainer'

const cp = (value: number): TrainerScore => ({ kind: 'cp', value })
const mate = (value: number): TrainerScore => ({ kind: 'mate', value })
const chess = new Chess()
const first = ['e2e4', 'd2d4', 'g1f3', 'h2h3']
const roots = [...first, ...chess.moves({ verbose: true }).map(move => move.lan).filter(move => !first.includes(move))]
const batch = (scores: TrainerScore[] = [cp(200), cp(190), cp(180), cp(75)]): TrainerBenchmark => ({
  fen: chess.fen(), depth: 12,
  moves: roots.map((uci, i) => ({ uci, score: scores[i] ?? cp(-100 - i) })),
})
const gradeFor = (picks: string[], scores?: TrainerScore[]) => gradeTrainerPosition(chess, picks, batch(scores))

describe('immutable variable-N Trainer metrics', () => {
  it('reproduces the N=2 oracle: B then D against A,B with off-list loss', () => {
    const grade = gradeFor(['d2d4', 'h2h3'])
    expect(grade.ndcg).toBeCloseTo(1 / (2 + 1 / Math.log2(3)), 10)
    expect(grade.hits).toBe(1)
    expect(grade.top.map(row => row.rank)).toEqual([1, 2])
    expect(grade.foundBest).toBe(false)
    expect(grade.ranked).toMatchObject([{ rank: 2, loss: { cp: 10 } }, { rank: 4, loss: { cp: 125 } }])
    const session = summarizeTrainerSession([scored(grade)])
    expect(session.cohorts[0]).toMatchObject({ size: 2, bestFirst: 0, bestFound: 0, recall: 0.5, positions: 1, candidates: 2 })
    expect(session.cohorts[0].thresholds[0]).toEqual({ cp: 10, first: 1, best: 1, all: 1 })
    expect(session.cohorts[0].thresholds.at(-1)).toEqual({ cp: 100, first: 1, best: 1, all: 1 })
    expect(gradeFor(['d2d4', 'e2e4']).foundBest).toBe(true)
    expect(gradeFor(roots.slice(0, 10)).ndcg).toBe(1)
  })

  it('keeps inclusive 10–100 cp cuts, equal-score loss zero, and only one engine #1', () => {
    const grade = gradeFor(roots.slice(1, 5), [cp(100), cp(100), cp(90), cp(50), cp(0)])
    const group = summarizeTrainerSession([scored(grade)]).cohorts[0]
    expect(grade.ranked[0]).toMatchObject({ rank: 2, loss: { kind: 'cp', cp: 0 } })
    expect(group.bestFound).toBe(0)
    expect(group.thresholds.map(row => row.cp)).toEqual([10, 20, 30, 40, 50, 60, 70, 80, 90, 100])
    expect(group.thresholds.map(row => row.all)).toEqual([2, 2, 2, 2, 3, 3, 3, 3, 3, 4])
  })

  it('treats equal mate distances as zero loss and unlike mates as qualitative misses', () => {
    expect([mate(-2), mate(6), cp(-3000), mate(-9), mate(2), cp(9000)].sort(compareTrainerScores))
      .toEqual([mate(2), mate(6), cp(9000), cp(-3000), mate(-9), mate(-2)])
    const grade = gradeFor(roots.slice(1, 5), [mate(2), mate(2), mate(3), cp(40), cp(10)])
    expect(grade.ranked.map(move => move.loss.kind)).toEqual(['same-mate', 'slower-mate', 'missed-mate', 'missed-mate'])
    expect(summarizeTrainerSession([scored(grade)]).cohorts[0].thresholds.at(-1)).toEqual({ cp: 100, first: 1, best: 1, all: 1 })
    const line = batch(roots.map((_, index) => mate(index - 20)))
    expect(gradeTrainerPosition(chess, [roots[1]], line).ranked[0].loss.kind).toBe('mated-sooner')
    expect(gradeTrainerPosition(chess, [roots.at(-1)!], { ...line, moves: line.moves.map((move, i) => i === 0 ? { ...move, score: cp(10) } : move) }).ranked[0].loss.kind).toBe('allows-mate')
  })

  it('partitions by variant, build, UCI version, budget and N without scoring skips', () => {
    const a = scored(gradeFor(roots.slice(0, 1)))
    const groups = [a, { ...a, id: 2 },
      { ...a, search: { ...a.search, engine: 'stockfish-19-lite' as const } },
      { ...a, search: { ...a.search, build: 'different build' } },
      { ...a, search: { ...a.search, version: 'different UCI version' } },
      { ...a, search: { ...a.search, seconds: 2 } }, scored(gradeFor(roots.slice(0, 2))),
      { id: 99, path: 'Skipped', turn: 'b', kind: 'skipped' } as const]
    const session = summarizeTrainerSession(groups)
    expect(session).toMatchObject({ positions: 7, candidates: 8, skipped: 1 })
    expect(session.cohorts.map(group => [group.positions, group.candidates])).toEqual([[2, 2], [1, 1], [1, 1], [1, 1], [1, 1], [1, 2]])
    expect(summarizeTrainerSession([groups.at(-1)!])).toMatchObject({ positions: 0, skipped: 1, empty: { recall: null, ndcg: null }, cohorts: [] })
  })

  it('rejects incomplete, illegal, duplicate, wrong-FEN, unsorted or invalid scores atomically', () => {
    const valid = batch(), [one, two, ...rest] = valid.moves
    for (const result of [null, { ...valid, fen: 'wrong' }, { ...valid, depth: 0 }, { ...valid, moves: [one, ...rest] },
      { ...valid, moves: [one, one, ...rest] }, { ...valid, moves: [two, one, ...rest] },
      { ...valid, moves: [{ ...one, uci: 'h1h8' }, two, ...rest] }, { ...valid, moves: [{ ...one, score: mate(0) }, two, ...rest] }]) {
      expect(() => gradeTrainerPosition(chess, [one.uci], result)).toThrow('No complete ranking')
    }
    for (const picks of [[], roots.slice(0, 11), [one.uci, one.uci], ['h1h8']]) expect(() => gradeFor(picks)).toThrow('distinct legal moves')
  })
})

function scored(grade: ReturnType<typeof gradeFor>): Extract<TrainerRecord, { kind: 'scored' }> {
  const engine = 'stockfish-18-lite', { build, version } = TRAINER_ENGINES[engine]
  return { id: 1, path: 'Start position', kind: 'scored', turn: 'w', grade, search: { engine, build, version, seconds: 1, elapsedMs: 1001, roots: roots.length } }
}
