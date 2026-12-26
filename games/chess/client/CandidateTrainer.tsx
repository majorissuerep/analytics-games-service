import { useMemo, useState } from 'react'
import { LoadingState } from '@/components/ui/LoadingState'
import { formatCp, lineQualityColor } from '@/lib/engine/reckless-presentation'
import { summarizeTrainerSession, TRAINER_ENGINE_LABEL, type TrainerGrade, type TrainerLoss, type TrainerRecord, type TrainerScore } from '../trainer'
import type { CandidateTrainer } from './use-candidate-trainer'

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

function Grade({ grade }: { grade: TrainerGrade }) {
  return <div className="chess-trainer-grade">
    <p className="chess-trainer-note">{grade.turn === 'w' ? 'White' : 'Black'} perspective · Depth {grade.depth}</p>
    <h4>Your ranking <small>Loss vs #1</small></h4>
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
    <p className="chess-trainer-note">{grade.hits}/{grade.top.length} in engine list. Numeric loss is in pawns; mate changes are labeled separately.</p>
  </div>
}

export function CandidateTrainerPanel({ trainer, play }: { trainer: CandidateTrainer; play: (uci: string) => void }) {
  const { phase, draft, legal, required, record, attempt } = trainer
  const [selection, setSelection] = useState('')
  const blind = phase === 'blind'
  const picking = blind || trainer.canPlay
  const sans = new Map(legal.map(move => [move.lan, move.san]))
  const options = blind ? legal.filter(move => !draft.includes(move.lan)) : legal
  const chosen = options.some(move => move.lan === selection) ? selection : ''
  return <section className="chess-trainer-panel" aria-label="Candidate ranking">
    {phase === 'opening' && <p className="chess-trainer-note">Play any opening move for White. Then rank Black’s replies.</p>}
    {blind && <>
      <h3>Rank candidates <small aria-live="polite">{draft.length}/{required}</small></h3>
      <p className="chess-trainer-note">{required < 5 ? 'Rank every legal move.' : 'Pick five distinct moves.'} Put the strongest first. Board picks don’t play a move.</p>
    </>}
    {phase === 'continue' && <p className="chess-trainer-note" role="status">{record?.kind === 'skipped' ? 'Position left unscored. Play any legal move.' : 'Ranking scored. Play any legal move to continue.'}</p>}
    {picking && <div className="chess-trainer-picker">
      <label>
        <span>{blind ? 'Legal candidates' : 'Legal moves'}</span>
        <select value={chosen} disabled={blind && !trainer.canAdd} onChange={event => setSelection(event.target.value)}>
          <option value="">{blind && !trainer.canAdd ? 'Ranking full' : 'Choose a move…'}</option>
          {options.map(move => <option value={move.lan} key={move.lan}>{move.san}</option>)}
        </select>
      </label>
      <button type="button" disabled={!chosen || (blind && !trainer.canAdd)} onClick={() => {
        (blind ? trainer.add : play)(chosen)
        setSelection('')
      }}>{blind ? 'Add candidate' : 'Play move'}</button>
    </div>}
    {attempt.kind === 'failed' && phase === 'failed' && <p className="chess-notice" role="alert">{attempt.message}</p>}
    {(blind || phase === 'scoring' || phase === 'failed') && draft.length > 0 && <ol className="chess-trainer-list" aria-label="Your ranking">
      {draft.map((uci, index) => <li key={uci} data-uci={uci}>
        <span className="chess-trainer-rank" aria-hidden="true">{index + 1}</span>
        <b>{sans.get(uci)}</b>
        {blind && <span className="chess-trainer-reorder">
          <button type="button" onClick={() => trainer.reorder(uci, -1)} aria-disabled={index === 0} aria-label={`Move ${sans.get(uci)} up`}>↑</button>
          <button type="button" onClick={() => trainer.reorder(uci, 1)} aria-disabled={index === draft.length - 1} aria-label={`Move ${sans.get(uci)} down`}>↓</button>
          <button type="button" onClick={() => trainer.remove(uci)} aria-label={`Remove ${sans.get(uci)}`}>×</button>
        </span>}
      </li>)}
    </ol>}
    {record?.kind === 'scored' && <section aria-label="Position feedback"><Grade grade={record.grade} /></section>}
    {phase === 'finished' && <p className="chess-trainer-note">Game over. Review your scored positions in Session.</p>}
  </section>
}

export function CandidateTrainerProgress({ trainer }: { trainer: CandidateTrainer }) {
  return trainer.attempt.kind === 'scoring' ? <div className="chess-trainer-progress">
    <LoadingState label={`Scoring · ${trainer.attempt.progress?.message ?? 'Connecting'}`} detail={trainer.attempt.progress?.detail} />
  </div> : null
}

function Rate({ count, total }: { count: number; total: number }) {
  return total ? <><b>{Math.round(100 * count / total)}%</b><small>{count}/{total}</small></> : <span aria-label="No scored samples">—</span>
}

export function CandidateTrainerSession({ records }: { records: TrainerRecord[] }) {
  const session = useMemo(() => summarizeTrainerSession(records), [records])
  const agreement = (value: number | null) => value === null ? '—' : `${(value * 100).toFixed(1)}%`
  return <section className="chess-trainer-panel" aria-label="Trainer session">
    <h3>Session results</h3>
    <p className="chess-trainer-note">{TRAINER_ENGINE_LABEL} · Fixed search budget</p>
    <dl className="chess-trainer-metrics">
      <div><dt>Scored positions</dt><dd>{session.positions}</dd></div>
      <div><dt>Scored candidates</dt><dd>{session.candidates}</dd></div>
      <div><dt>Unscored positions</dt><dd>{session.skipped}</dd></div>
      <div><dt>Engine #1 found</dt><dd aria-label="Exact engine best move found">{session.positions ? `${session.bestFound}/${session.positions}` : '—'}</dd></div>
      <div><dt>Order (NDCG@5)</dt><dd>{agreement(session.ndcg)}</dd></div>
      <div><dt>Coverage (recall@5)</dt><dd>{agreement(session.recall)}</dd></div>
    </dl>
    {!session.positions && <p className="chess-trainer-note">No scored positions yet.</p>}
    <table className="chess-trainer-distribution">
      <caption>Cumulative hit rates</caption>
      <thead><tr><th scope="col">Within</th><th scope="col">First</th><th scope="col">Best</th><th scope="col">All</th></tr></thead>
      <tbody>{session.thresholds.map(row => <tr key={row.cp}>
        <th scope="row">{(row.cp / 100).toFixed(1)}</th>
        <td><Rate count={row.first} total={session.positions} /></td>
        <td><Rate count={row.best} total={session.positions} /></td>
        <td><Rate count={row.all} total={session.candidates} /></td>
      </tr>)}</tbody>
    </table>
    <p className="chess-trainer-note">Within this many pawns of engine #1. First is your #1 pick; Best is your strongest pick; All counts each scored candidate. Equal mate scores count as hits; other mate changes do not. Engine order breaks score ties for order, coverage and discovery.</p>
    {records.length > 0 && <div className="chess-trainer-history">
      <h4>Position history</h4>
      {[...records].reverse().map(record => <details key={record.ply}>
        <summary>Move {Math.floor(record.ply / 2) + 1} · {record.ply % 2 ? 'Black' : 'White'} · {record.kind === 'scored' ? 'Scored' : 'Unscored'}</summary>
        {record.kind === 'scored' ? <Grade grade={record.grade} /> : <p className="chess-trainer-note">Continued without scoring.</p>}
      </details>)}
    </div>}
  </section>
}