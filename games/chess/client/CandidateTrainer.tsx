import { useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { Color } from 'chess.js'
import { LoadingState } from '@/components/ui/LoadingState'
import { formatCp, lineQualityColor } from '@/lib/engine/reckless-presentation'
import {
  summarizeTrainerSession, TRAINER_ENGINES, TRAINER_MAX_CANDIDATES, TRAINER_MAX_SECONDS,
  type TrainerConfig, type TrainerEngine, type TrainerLoss, type TrainerRecord, type TrainerScore,
} from '../trainer'
import { trainerCanAdvance, trainerCanEdit, trainerPath } from '../trainer-game'
import { useCandidateTrainer } from './use-candidate-trainer'
import { CandidateTrainerBoard } from './CandidateTrainerBoard'
import { resultFor } from './chess-logic'

export function TrainerSettings({ config, onChange, disabled = false }: { config: TrainerConfig; onChange: (config: TrainerConfig) => void; disabled?: boolean }) {
  return <div className="chess-trainer-settings" role="group" aria-label="Trainer search settings">
    <label>Engine<select value={config.engine} disabled={disabled} onChange={event => onChange({ ...config, engine: event.target.value as TrainerEngine })}>
      {Object.entries(TRAINER_ENGINES).map(([id, engine]) => <option key={id} value={id}>{engine.label}</option>)}
    </select></label>
    <label>Budget<select value={config.seconds} disabled={disabled} onChange={event => onChange({ ...config, seconds: Number(event.target.value) })}>
      {Array.from({ length: TRAINER_MAX_SECONDS }, (_, index) => <option key={index} value={index + 1}>{index + 1} s</option>)}
    </select></label>
  </div>
}

function scoreText(score: TrainerScore) {
  if (score.kind === 'cp') return formatCp(score.value)
  return score.value > 0 ? `Mate in ${score.value}` : `Mated in ${-score.value}`
}

function Loss({ loss }: { loss: TrainerLoss }) {
  const color = loss.kind === 'cp' ? lineQualityColor({ deltaCp: loss.cp, quality: 'cp' })
    : loss.kind === 'same-mate' ? lineQualityColor({ deltaCp: 0, quality: 'cp' })
      : lineQualityColor({ deltaCp: null, quality: loss.kind })
  const labels = { 'same-mate': 'Same mate', 'slower-mate': 'Slower mate', 'missed-mate': 'Misses mate', 'allows-mate': 'Allows mate', 'mated-sooner': 'Mated sooner' }
  return <strong className="chess-trainer-loss" style={{ color }}>{loss.kind === 'cp' ? formatCp(-loss.cp) : labels[loss.kind]}</strong>
}

const side = (turn: Color) => turn === 'w' ? 'White' : 'Black'
const percent = (value: number | null) => value === null ? '—' : `${(value * 100).toFixed(1)}%`

function Grade({ record }: { record: Extract<TrainerRecord, { kind: 'scored' }> }) {
  const { grade, search } = record
  return <div className="chess-trainer-grade">
    <p className="chess-trainer-note">{side(grade.turn)} perspective · {search.version} ({search.build}) · {search.seconds} s budget · <span data-search-ms={search.elapsedMs}>{(search.elapsedMs / 1000).toFixed(2)} s search</span> · depth {grade.depth} · {search.roots} legal roots</p>
    <p className="chess-trainer-note"><b>Order</b> {percent(grade.ndcg)} · <b>Recall</b> {grade.hits}/{grade.top.length} · {grade.ranked[0].rank === 1 ? 'Engine #1 first' : grade.foundBest ? 'Engine #1 found' : 'Engine #1 not picked'}</p>
    <h4>Your blind ranking <small>Loss vs #1</small></h4>
    <ol aria-label="Your scored ranking" className="chess-trainer-list">
      {grade.ranked.map((move, index) => <li key={move.uci} data-uci={move.uci}>
        <span className="chess-trainer-rank" aria-hidden="true">{index + 1}</span>
        <span className="chess-trainer-score-move"><b>{move.san}</b><small>Score {scoreText(move.score)} · Engine #{move.rank}</small></span>
        <Loss loss={move.loss} />
      </li>)}
    </ol>
    <h4>Engine top {grade.top.length} <small>Loss vs #1</small></h4>
    <ol aria-label="Engine top moves" className="chess-trainer-list">
      {grade.top.map(move => <li key={move.uci} data-uci={move.uci}>
        <span className="chess-trainer-rank" aria-hidden="true">{move.rank}</span>
        <span className="chess-trainer-score-move"><b>{move.san}</b><small>Score {scoreText(move.score)}</small></span>
        <Loss loss={move.loss} />
      </li>)}
    </ol>
    <p className="chess-trainer-note">Loss is in pawns. Changes in forced mate are labeled separately.</p>
  </div>
}

function Rate({ count, total }: { count: number; total: number }) {
  return total ? <><b>{Math.round(100 * count / total)}%</b><small>{count}/{total}</small></> : <span aria-label="No scored samples">—</span>
}

type DistributionStats = Pick<ReturnType<typeof summarizeTrainerSession>['empty'], 'positions' | 'candidates' | 'thresholds'>

function Distribution({ stats }: { stats: DistributionStats }) {
  return <table className="chess-trainer-distribution">
    <caption>Cumulative hit rates</caption>
    <thead><tr><th scope="col">Within</th><th scope="col">First</th><th scope="col">Best</th><th scope="col">All</th></tr></thead>
    <tbody>{stats.thresholds.map(row => <tr key={row.cp}>
      <th scope="row">{(row.cp / 100).toFixed(1)}</th>
      <td><Rate count={row.first} total={stats.positions} /></td>
      <td><Rate count={row.best} total={stats.positions} /></td>
      <td><Rate count={row.all} total={stats.candidates} /></td>
    </tr>)}</tbody>
  </table>
}

function CandidateTrainerSession({ records }: { records: TrainerRecord[] }) {
  const session = useMemo(() => summarizeTrainerSession(records), [records])
  return <section className="chess-trainer-panel" aria-label="Trainer session">
    <h3>Session results</h3>
    <dl className="chess-trainer-metrics">
      <div><dt>Scored positions</dt><dd>{session.positions}</dd></div>
      <div><dt>Scored candidates</dt><dd>{session.candidates}</dd></div>
      <div><dt>Unscored positions</dt><dd>{session.skipped}</dd></div>
    </dl>
    {!session.positions && <><p className="chess-trainer-note">No scored positions yet.</p><Distribution stats={session.empty} /></>}
    {session.cohorts.map(group => <section className="chess-trainer-panel chess-trainer-cohort" key={group.key} aria-label={`${group.search.version}, ${group.search.seconds} seconds, ${group.size} picks`}>
      <h4>{TRAINER_ENGINES[group.search.engine].label} · {group.search.seconds} s · N={group.size}</h4>
      <p className="chess-trainer-note">{group.search.version} · {group.search.build} · {group.positions} scored {group.positions === 1 ? 'position' : 'positions'}</p>
      <dl className="chess-trainer-metrics">
        <div><dt>Engine #1 first</dt><dd>{group.bestFirst}/{group.positions}</dd></div>
        <div><dt>Engine #1 found</dt><dd>{group.bestFound}/{group.positions}</dd></div>
        <div><dt>Order (NDCG@{group.size})</dt><dd>{percent(group.ndcg)}</dd></div>
        <div><dt>Coverage (recall@{group.size})</dt><dd>{percent(group.recall)}</dd></div>
      </dl>
      <Distribution stats={group} />
    </section>)}
    <p className="chess-trainer-note">Within this many pawns of engine #1. First is your first pick; Best is your strongest submitted pick; All counts each scored candidate. Equal mate distances count as hits. Rates describe only their engine, budget and list-size group.</p>
    {records.length > 0 && <div className="chess-trainer-history">
      <h4>Position history</h4>
      {[...records].reverse().map(record => <details key={record.id}>
        <summary>{record.path} · {side(record.turn)} · {record.kind === 'scored' ? `N=${record.grade.ranked.length}` : 'Unscored'}</summary>
        {record.kind === 'scored' ? <Grade record={record} /> : <p className="chess-trainer-note">Continued without scoring.</p>}
      </details>)}
    </div>}
  </section>
}

const tabs = ['Candidates', 'Feedback', 'Queue', 'Session'] as const

function ignoreHeldActivation(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault()
}

export function CandidateTrainerGame({ initial, saveSettings, orientation, leave }: {
  initial: TrainerConfig; saveSettings: (config: TrainerConfig) => void; orientation: Color; leave: () => void;
}) {
  const { state, dispatch, cancel } = useCandidateTrainer(initial)
  const [tab, setTab] = useState<typeof tabs[number]>('Candidates')
  const dock = useRef<HTMLElement>(null)
  const actionLostFocus = useRef(false)
  const watchActionFocus = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return
    // React cleans up the ref before removing the focused control. Do not
    // remember focus on controls the user has already left.
    return () => { if (button.ownerDocument.activeElement === button) actionLostFocus.current = true }
  }, [])
  useLayoutEffect(() => {
    if (!actionLostFocus.current) return
    actionLostFocus.current = false
    const doc = dock.current?.ownerDocument
    if (doc?.hasFocus() && doc.activeElement === doc.body) {
      dock.current?.querySelector<HTMLButtonElement>('[data-trainer-focus-target]')?.focus({ preventScroll: true })
    }
  })
  const actionFocus = { ref: watchActionFocus, onKeyDown: ignoreHeldActivation }
  const { current, draft, locked, record, run, pending, config, complete } = state
  const path = trainerPath(current.branch)
  const pathText = path.join(' / ') || 'Start position'
  const compactPath = path.length > 3 ? `… / ${path.slice(-3).join(' / ')}` : pathText
  const editable = trainerCanEdit(state)
  const advance = trainerCanAdvance(state)
  const limit = Math.min(TRAINER_MAX_CANDIDATES, current.legal.length)
  const candidateHelp = complete ? 'No positions remain. Review any blind grades in Session.'
    : current.terminal ? 'This branch is over. Next position continues the queue.'
      : record ? 'Edit this list to choose what gets queued. Your blind grade stays the same.'
        : locked ? 'Your blind order is locked.'
          : draft.length === limit ? 'List full. Remove a move to add another.' : 'Tap or drag a legal move to rank it. The board stays put.'
  const sans = new Map(current.legal.map(move => [move.lan, move.san]))
  const runningLocked = Boolean(locked && run.kind === 'active')
  const busy = run.kind === 'active' && (run.stage !== 'ready' || runningLocked)

  function next() {
    dispatch({ type: 'next', id: current.branch.id })
    setTab('Candidates')
  }

  function change(config: TrainerConfig) {
    dispatch({ type: 'configure', config })
    saveSettings(config)
    if (locked) setTab('Candidates')
  }

  function evaluate() {
    dispatch({ type: 'evaluate' })
    setTab('Feedback')
  }

  // When an active evaluation completes, the selected Feedback tab shows it
  // directly. Users inspecting Queue or Session are not thrown out of that pane.
  return <section className="chess-game-layout chess-trainer-layout">
    <CandidateTrainerBoard key={current.branch.id} chess={current.chess} orientation={orientation} legal={current.legal} draft={draft} editable={editable} limit={limit}
      onPick={uci => { dispatch({ type: 'add', uci }); setTab('Candidates') }} />
    <aside ref={dock} className="chess-sidebar chess-trainer-dock" aria-label="Trainer controls">
      <div className="chess-trainer-position">
        <div className="chess-status"><span className={`turn-dot ${current.chess.turn() === 'w' ? 'white' : 'black'}`} aria-hidden="true" />
          <h2>{current.terminal ? resultFor(current.chess) : `${side(current.chess.turn())} to move`}</h2></div>
        <span className="chess-trainer-path" aria-label={`Current path: ${pathText}`} title={pathText}>{compactPath}</span>
      </div>
      <TrainerSettings config={config} onChange={change} disabled={runningLocked || complete} />
      <div className="chess-trainer-status-line">
        <div>
          {run.kind === 'active' && <div className="chess-trainer-progress" hidden={!busy}><LoadingState key={state.generation}
            label={run.stage === 'starting' ? 'Loading engine' : run.stage === 'ready' ? 'Revealing score' : locked ? 'Waiting for score' : 'Analyzing in background'} /></div>}
          {!busy && (run.kind === 'failed' ? <p className="chess-trainer-error" role="alert">{run.message}</p>
            : <p role="status">{complete ? 'Queue complete' : current.terminal ? 'Terminal branch · no search' : record ? 'Settings apply to the next position' : 'Analysis ready · still blind'}</p>)}
        </div>
        {/* A second press on Cancel must hit neither recovery action. */}
        {run.kind === 'active' && <button {...actionFocus} data-trainer-focus-target type="button" className="chess-trainer-cancel" onClick={cancel}>Cancel</button>}
      </div>
      <nav className="chess-utility-tabs" aria-label="Trainer details">
        {tabs.map(name => <button key={name} type="button" aria-pressed={tab === name} data-trainer-focus-target={complete && name === 'Session' ? true : undefined}
          onClick={() => setTab(name)}>{name}{name === 'Queue' && pending.length > 0 && <small aria-hidden="true"> {pending.length}</small>}</button>)}
      </nav>
      <div key={`${current.branch.id}:${tab}`} className="chess-utility-details" data-scroll-owner="chess-utility-details" role="region" aria-label="Selected trainer details" tabIndex={0}>
        {tab === 'Candidates' && <section className="chess-trainer-panel" aria-label="Candidate ranking">
          <h3>{record ? 'Exploration list' : 'Rank candidates'}<small>{draft.length}/{limit}</small></h3>
          <p className="chess-trainer-note">{candidateHelp}</p>
          {draft.length > 0 && <ol className="chess-trainer-list" aria-label="Your ranking">
            {draft.map((uci, index) => <li key={uci} data-uci={uci}>
              <span className="chess-trainer-rank" aria-hidden="true">{index + 1}</span><b>{sans.get(uci)}</b>
              {editable && <span className="chess-trainer-reorder">
                <button type="button" onClick={() => dispatch({ type: 'reorder', uci, by: -1 })} aria-disabled={index === 0} aria-label={`Move ${sans.get(uci)} up`}>↑</button>
                <button type="button" onClick={() => dispatch({ type: 'reorder', uci, by: 1 })} aria-disabled={index === draft.length - 1} aria-label={`Move ${sans.get(uci)} down`}>↓</button>
                <button type="button" onClick={() => dispatch({ type: 'remove', uci })} aria-label={`Remove ${sans.get(uci)}`}>×</button>
              </span>}
            </li>)}
          </ol>}
        </section>}
        {tab === 'Feedback' && <section className="chess-trainer-panel" aria-label="Position feedback">
          <h3>Blind feedback</h3>
          {record?.kind === 'scored' ? <Grade record={record} /> : <p className="chess-trainer-note">{record ? 'This position was left unscored.' : locked && run.kind === 'failed' ? 'Retry the locked ranking, or change settings to edit it again.' : locked ? 'Your score will appear when analysis completes.' : 'Engine ranks and scores stay hidden until you Evaluate.'}</p>}
        </section>}
        {tab === 'Queue' && <section className="chess-trainer-panel" aria-label="Position queue">
          <h3>Position queue <small>{pending.length} pending</small></h3>
          <p className="chess-trainer-note chess-trainer-full-path"><b>Current:</b> {pathText}</p>
          {pending.length ? <ol className="chess-trainer-list" aria-label="Pending positions">{pending.map((branch, index) => <li key={branch.id}>
            <span className="chess-trainer-rank" aria-hidden="true">{index + 1}</span><b className="chess-trainer-full-path">{trainerPath(branch).join(' / ')}</b>
          </li>)}</ol> : <p className="chess-trainer-note">No positions waiting.</p>}
          {!complete && <p className="chess-trainer-note">Next position adds the final list after the pending positions, then opens the oldest.</p>}
        </section>}
        {tab === 'Session' && <CandidateTrainerSession records={state.records} />}
      </div>
      <div className="chess-actions">
        {(advance || complete) && <button {...actionFocus} ref={complete ? undefined : watchActionFocus} data-trainer-focus-target={advance || undefined}
          type="button" className="chess-trainer-submit" disabled={complete} onClick={event => { if (event.detail <= 1) next() }}>Next position</button>}
        {!advance && !complete && !locked && <button {...actionFocus} type="button" className="chess-trainer-submit" disabled={!draft.length} onClick={evaluate}>Evaluate</button>}
        {run.kind === 'failed' && <button {...actionFocus} data-trainer-focus-target type="button" className={locked ? 'chess-trainer-submit' : 'chess-trainer-recover'}
          onClick={() => dispatch({ type: 'retry' })}>Retry</button>}
        {run.kind === 'failed' && locked && <button {...actionFocus} type="button" className="chess-trainer-recover"
          onClick={() => { dispatch({ type: 'skip' }); setTab('Candidates') }}>Continue unscored</button>}
        <button type="button" className="chess-trainer-leave" onClick={leave}>Leave game</button>
      </div>
    </aside>
  </section>
}
