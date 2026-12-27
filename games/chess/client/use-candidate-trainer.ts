import { useEffect, useReducer, useRef } from 'react'
import { startTrainer, trainerReducer, type TrainerWorkerEvent } from '../trainer-game'
import { TRAINER_BOOT_MS, TRAINER_GRACE_MS, type TrainerConfig } from '../trainer'
import { TRAINER_OVERRUN_ERROR, TRAINER_START_ERROR, type TrainerWorkerRequest } from '../trainer-uci'

type Job = { evaluate: () => void; stop: () => void; cancel: () => void }

/** The parent owns deadlines so even a stuck or crashed worker cannot strand the dock. */
function beginSearch(request: TrainerWorkerRequest, receive: (event: TrainerWorkerEvent) => void): Job {
  let worker: Worker | undefined
  let timer: number | undefined
  let stopped = false, requested = false
  let stage: 'starting' | 'thinking' | 'ready' = 'starting'
  const stop = () => {
    stopped = true
    window.clearTimeout(timer)
    // Terminating the supervisor also ends its owned engine worker and WASM fetches.
    worker?.terminate()
    worker = undefined
  }
  const fail = (message: string) => {
    if (stopped) return
    stop()
    receive({ kind: 'failed', message })
  }
  const deadline = (ms: number, error: string) => {
    window.clearTimeout(timer)
    timer = window.setTimeout(() => fail(error), ms)
  }
  const revealDeadline = () => deadline(TRAINER_GRACE_MS, 'Engine did not reveal the score. Retry.')
  deadline(TRAINER_BOOT_MS, TRAINER_START_ERROR)
  try {
    worker = new Worker(new URL('./candidate-trainer.worker.ts', import.meta.url), { name: 'chess-candidate-trainer' })
    worker.onmessage = ({ data }: MessageEvent<TrainerWorkerEvent>) => {
      if (stopped) return
      if (data.kind === 'thinking' && stage === 'starting') {
        stage = 'thinking'
        deadline(request.config.seconds * 1000 + TRAINER_GRACE_MS, TRAINER_OVERRUN_ERROR)
      } else if (data.kind === 'ready' && stage === 'thinking') {
        stage = 'ready'
        window.clearTimeout(timer)
        if (requested) revealDeadline()
      } else if (data.kind === 'result' && requested) stop()
      else if (data.kind === 'failed') stop()
      else return
      receive(data)
    }
    worker.onerror = () => fail(TRAINER_START_ERROR)
    worker.onmessageerror = () => fail('Engine response could not be read. Retry.')
    worker.postMessage(request)
  } catch { queueMicrotask(() => fail(TRAINER_START_ERROR)) }
  return {
    evaluate() {
      if (stopped || requested) return
      requested = true
      if (stage === 'ready') revealDeadline()
      try { worker?.postMessage({ kind: 'evaluate' }) } catch { fail('Engine did not accept Evaluate. Retry.') }
    },
    stop,
    cancel: () => fail('Search canceled. Retry or change settings.'),
  }
}

export function useCandidateTrainer(initial: TrainerConfig) {
  const [state, dispatch] = useReducer(trainerReducer, initial, startTrainer)
  const active = useRef<Job | null>(null)
  const { current, config, generation, locked } = state
  const searching = state.run.kind === 'active'
  useEffect(() => {
    if (!searching) return
    const job = beginSearch({ kind: 'start', config, fen: current.chess.fen(), position: current.position, roots: current.legal.map(move => move.lan) },
      event => dispatch({ type: 'worker', generation, event }))
    active.current = job
    const hidden = () => job.cancel()
    window.addEventListener('pagehide', hidden)
    return () => {
      window.removeEventListener('pagehide', hidden)
      if (active.current === job) active.current = null
      job.stop()
    }
  }, [searching, config, current, generation])
  useEffect(() => {
    if (locked && searching) active.current?.evaluate()
  }, [locked, searching, generation])
  return { state, dispatch, cancel: () => active.current?.cancel() }
}
