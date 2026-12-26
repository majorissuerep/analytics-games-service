import { Chess } from 'chess.js'
import { describe, expect, it } from 'vitest'
import { gradeTrainerPosition, summarizeTrainerSession, type TrainerBenchmark, type TrainerScore } from './trainer'

const cp = (value: number): TrainerScore => ({ kind: 'cp', value })
const mate = (value: number): TrainerScore => ({ kind: 'mate', value })

function benchmark(chess: Chess, scores: TrainerScore[]): TrainerBenchmark {
  return { fen: chess.fen(), depth: 8, moves: chess.moves({ verbose: true }).map((move, index) => ({
    uci: move.lan,
    score: scores[index] ?? cp(-500),
  })) }
}

function grade(chess: Chess, result: TrainerBenchmark, ranks: number[]) {
  return gradeTrainerPosition(chess, ranks.map(rank => result.moves[rank - 1].uci), result)
}

describe('candidate scoring and session metrics', () => {
  it('uses human order, includes off-list scores and counts inclusive, separate denominators', () => {
    const chess = new Chess()
    chess.move('e4')
    const result = benchmark(chess, [0, 10, 11, 30, 50, 50, 60, 70, 80, 90, 100, 101].map(loss => cp(-loss)))
    const ranks = [2, 12, 4, 6, 11]
    const scored = grade(chess, result, ranks)
    expect(scored.turn).toBe('b')
    expect(scored.ranked.map(move => move.rank)).toEqual(ranks)
    expect(scored.ranked[1].loss).toEqual({ kind: 'cp', cp: 101 })
    expect(scored.hits).toBe(2)
    expect(scored.foundBest).toBe(false)
    expect(scored.ndcg).toBeCloseTo((4 + 2 / Math.log2(4)) / (5 + 4 / Math.log2(3) + 3 / Math.log2(4) + 2 / Math.log2(5) + 1 / Math.log2(6)))

    const forced = new Chess()
    for (const move of 'e4 e5 Nf3 Nc6 Bc4 d6 Nc3 Bg4 Nxe5 Bxd1 Bxf7+'.split(' ')) forced.move(move)
    const only = grade(forced, benchmark(forced, [mate(-1)]), [1])
    expect(only.ranked.map(move => move.san)).toEqual(['Ke7'])
    const session = summarizeTrainerSession([{ kind: 'scored', ply: 1, grade: scored }, { kind: 'skipped', ply: 2 }, { kind: 'scored', ply: 3, grade: only }])
    expect(session).toMatchObject({ positions: 2, skipped: 1, candidates: 6, bestFound: 1, ndcg: (1 + scored.ndcg) / 2, recall: 0.7 })
    expect(session.thresholds).toHaveLength(10)
    expect(session.thresholds.map(row => row.all)).toEqual([2, 2, 3, 3, 4, 4, 4, 4, 4, 5])
    expect(session.thresholds[0]).toEqual({ cp: 10, first: 2, best: 2, all: 2 })
    expect(session.thresholds[9]).toEqual({ cp: 100, first: 2, best: 2, all: 5 })
  })

  it('counts an off-list tie as a zero-loss hit without treating it as rank #1 or top five', () => {
    const chess = new Chess()
    const result = benchmark(chess, Array.from({ length: 6 }, () => cp(25)))
    const scored = grade(chess, result, [6, 7, 8, 9, 10])
    expect(scored).toMatchObject({ ndcg: 0, hits: 0, foundBest: false, bestCandidate: { rank: 6, loss: { kind: 'cp', cp: 0 } } })
    expect(summarizeTrainerSession([{ kind: 'scored', ply: 1, grade: scored }]).thresholds[0]).toEqual({ cp: 10, first: 1, best: 1, all: 1 })
  })

  it('keeps mate loss qualitative and counts identical signed distances as ties', () => {
    const chess = new Chess()
    const winning = grade(chess, benchmark(chess, [mate(2), mate(2), mate(4), cp(100), cp(99)]), [3, 2, 4, 5, 1])
    expect(winning.ranked.map(move => move.loss.kind)).toEqual(['slower-mate', 'same-mate', 'missed-mate', 'missed-mate', 'same-mate'])
    expect(summarizeTrainerSession([{ kind: 'scored', ply: 1, grade: winning }]).thresholds[9]).toEqual({ cp: 100, first: 0, best: 1, all: 2 })
    const losing = grade(chess, benchmark(chess, chess.moves().map((_, index) => mate(index < 2 ? -5 : -2))), [3, 2, 4, 5, 6])
    expect(losing).toMatchObject({ foundBest: false, bestCandidate: { loss: { kind: 'same-mate' } } })
    expect(losing.ranked[0].loss.kind).toBe('mated-sooner')
    const mixed = grade(chess, benchmark(chess, chess.moves().map((_, index) => index === 0 ? cp(-200) : mate(-4))), [1, 2, 3, 4, 5])
    expect(mixed.ranked[1].loss.kind).toBe('allows-mate')
  })

  it('shows no rates when all observations are skipped or absent', () => {
    expect(summarizeTrainerSession([])).toMatchObject({ positions: 0, candidates: 0, skipped: 0, ndcg: null, recall: null })
    expect(summarizeTrainerSession([{ kind: 'skipped', ply: 1 }])).toMatchObject({ positions: 0, candidates: 0, skipped: 1, ndcg: null, recall: null })
  })

  it('validates promotions as distinct and rejects stale, partial, unordered, duplicate and illegal results', () => {
    const chess = new Chess('4k3/P7/8/8/8/8/8/4K3 w - - 0 1')
    const result = benchmark(chess, [])
    const picks = ['a7a8q', 'a7a8r', 'a7a8b', 'a7a8n', 'e1e2']
    expect(gradeTrainerPosition(chess, picks, result).ranked.map(move => move.san)).toEqual(['a8=Q+', 'a8=R+', 'a8=B', 'a8=N', 'Ke2'])
    for (const bad of [picks.slice(1), [...picks.slice(1), 'a7a8r'], [...picks.slice(1), 'a7a8']]) {
      expect(() => gradeTrainerPosition(chess, bad, result)).toThrow(/required legal/)
    }
    const [first, ...rest] = result.moves
    for (const bad of [
      { ...result, fen: new Chess().fen() }, { ...result, depth: 0 }, { ...result, moves: rest },
      { ...result, moves: [rest[0], ...rest] }, { ...result, moves: [{ ...first, score: mate(0) }, ...rest] },
      { ...result, moves: [{ ...first, score: cp(-550) }, ...rest] },
    ]) expect(() => gradeTrainerPosition(chess, picks, bad)).toThrow(/complete score/)
    expect(() => gradeTrainerPosition(new Chess('7k/6Q1/6K1/8/8/8/8/8 b - - 0 1'), [], result)).toThrow(/required legal/)
  })
})
