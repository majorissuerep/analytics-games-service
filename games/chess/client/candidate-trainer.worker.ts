import { TRAINER_ENGINES } from '../trainer'
import { TRAINER_START_ERROR, trainerUci, type TrainerWorkerRequest } from '../trainer-uci'
import type { TrainerWorkerEvent } from '../trainer-game'

// This supervisor alone sees raw UCI output. Engines run in one disposable
// child at a time; no score, root line or depth crosses into the page blind.
const scope = globalThis as unknown as {
  onmessage: (event: MessageEvent<TrainerWorkerRequest | { kind: 'evaluate' }>) => void
  postMessage: (event: TrainerWorkerEvent) => void
  close: () => void
}
let uci: ReturnType<typeof trainerUci> | undefined
scope.onmessage = ({ data }) => {
  if (data.kind === 'evaluate') { uci?.evaluate(); return }
  if (uci) return
  let child: Worker | undefined
  const report = (event: TrainerWorkerEvent) => {
    if (event.kind !== 'thinking') { child?.terminate(); child = undefined }
    scope.postMessage(event)
    if (event.kind === 'failed' || event.kind === 'result') scope.close()
  }
  try {
    // Both URLs are pinned, same-origin, single-thread WASM assets.
    child = new Worker(TRAINER_ENGINES[data.config.engine].url)
    uci = trainerUci(data, command => child?.postMessage(command), report)
    child.onmessage = ({ data: output }: MessageEvent<unknown>) => { if (typeof output === 'string') uci?.receive(output) }
    child.onerror = child.onmessageerror = () => uci?.fail(TRAINER_START_ERROR)
    uci.start()
  } catch { report({ kind: 'failed', message: TRAINER_START_ERROR }) }
}
