import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Chess } from 'chess.js'
import { requestEngine } from '@/lib/engine/client/request-engine'
import type { EngineProgress } from '@/lib/engine/engine-progress'
import { gradeTrainerPosition, TRAINER_MAX_CANDIDATES, TRAINER_PURPOSE, type TrainerRecord } from '../trainer'

type Attempt = { kind: 'blind' } | { kind: 'scoring'; progress?: EngineProgress } | { kind: 'failed'; message: string }
const stopped: Attempt = { kind: 'failed', message: 'Scoring canceled. Retry or continue without a score.' }
type Replay = { startFen: string; moves: string[] }

export function useCandidateTrainer(enabled: boolean, chess: Chess, ply: number, finished: boolean) {
  const [draft, setDraft] = useState<string[]>([])
  const [records, setRecords] = useState<TrainerRecord[]>([])
  const [attempt, setAttempt] = useState<Attempt>({ kind: 'blind' })
  const operation = useRef<AbortController | null>(null)
  const legal = useMemo(() => enabled && !finished ? chess.moves({ verbose: true }) : [], [enabled, chess, finished])
  const required = Math.min(TRAINER_MAX_CANDIDATES, legal.length)
  const record = records.find(entry => entry.ply === ply)
  const phase = finished ? 'finished' : !ply ? 'opening' : record ? 'continue' : attempt.kind
  const canPlay = phase === 'opening' || phase === 'continue'
  const canAdd = phase === 'blind' && draft.length < required
  const canSubmit = phase === 'blind' && required > 0 && draft.length === required

  const abort = useCallback(() => {
    const active = operation.current
    operation.current = null
    active?.abort()
    return Boolean(active)
  }, [])

  const cancel = useCallback(() => {
    if (abort()) setAttempt(stopped)
  }, [abort])

  useEffect(() => {
    window.addEventListener('pagehide', cancel)
    return () => {
      window.removeEventListener('pagehide', cancel)
      abort()
    }
  }, [abort, cancel])

  function changePosition(newPly: number) {
    abort()
    setDraft([])
    setAttempt({ kind: 'blind' })
    setRecords(current => current.filter(entry => entry.ply <= newPly))
  }

  function add(uci: string) {
    if (!canAdd || !legal.some(move => move.lan === uci)) return
    setDraft(current => current.length < required && !current.includes(uci) ? [...current, uci] : current)
  }

  function remove(uci: string) {
    if (phase === 'blind') setDraft(current => current.filter(move => move !== uci))
  }

  function reorder(uci: string, direction: -1 | 1) {
    if (phase !== 'blind') return
    setDraft(current => {
      const from = current.indexOf(uci)
      const to = from + direction
      if (from < 0 || to < 0 || to >= current.length) return current
      const next = [...current]
      next[from] = current[to]
      next[to] = uci
      return next
    })
  }

  async function score(replay?: Replay) {
    if (operation.current || (!canSubmit && phase !== 'failed')) return
    const controller = new AbortController()
    operation.current = controller
    setAttempt({ kind: 'scoring' })
    try {
      const response = await requestEngine<unknown>('/api/chess/analyse', { purpose: TRAINER_PURPOSE, fen: chess.fen(), replay }, {
        signal: controller.signal,
        onProgress: progress => {
          if (operation.current === controller) setAttempt({ kind: 'scoring', progress })
        },
      })
      if (operation.current !== controller) return
      const grade = gradeTrainerPosition(chess, draft, response)
      setRecords(current => [...current, { kind: 'scored', ply, grade }])
      setAttempt({ kind: 'blind' })
    } catch (error) {
      if (operation.current === controller) {
        setAttempt({ kind: 'failed', message: error instanceof Error ? error.message : 'Scoring failed. Retry when ready.' })
      }
    } finally {
      if (operation.current === controller) operation.current = null
    }
  }

  function skip() {
    if (phase === 'failed') {
      setRecords(current => current.some(entry => entry.ply === ply) ? current : [...current, { kind: 'skipped', ply }])
      setAttempt({ kind: 'blind' })
    }
  }

  return { phase, attempt, legal, required, draft, record, records, canPlay, canAdd, canSubmit, changePosition, add, remove, reorder, score, skip, cancel }
}

export type CandidateTrainer = ReturnType<typeof useCandidateTrainer>
