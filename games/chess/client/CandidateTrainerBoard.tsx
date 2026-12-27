import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { SQUARES, type Chess, type Color, type Move, type Square } from 'chess.js'
import { defaultPieces } from 'react-chessboard'
import { kingSquare } from './chess-logic'

type Props = {
  chess: Chess
  orientation: Color
  legal: readonly Move[]
  draft: readonly string[]
  editable: boolean
  limit: number
  onPick: (uci: string) => void
}

const pieceNames = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' } as const
const promotionPieces = { q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' } as const

function Piece({ piece, square }: { piece: ReturnType<Chess['get']>; square: Square }) {
  if (!piece) return null
  const Render = defaultPieces[`${piece.color}${piece.type.toUpperCase()}`]
  return <span data-piece={`${piece.color}${piece.type.toUpperCase()}`} aria-hidden="true"><Render square={square} /></span>
}

function Promotion({ moves, choose, close }: { moves: Move[]; choose: (move: Move) => void; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { dialog.current?.showModal() }, [])
  return <dialog className="promotion-card chess-trainer-promotion" ref={dialog} aria-labelledby="trainer-promotion-title" onClose={close}>
    <h2 id="trainer-promotion-title">Promote pawn</h2>
    <div>{moves.map(move => <button key={move.lan} onClick={() => { dialog.current?.close(); choose(move) }}>{promotionPieces[move.promotion as keyof typeof promotionPieces]}</button>)}</div>
    <button onClick={() => dialog.current?.close()}>Cancel</button>
  </dialog>
}

type Pointer = { id: number; from: Square; x: number; y: number; dragged: boolean }

/** The playfield renders the current branch only; drag ghosts never change its pieces. */
export function CandidateTrainerBoard({ chess, orientation, legal, draft, editable, limit, onPick }: Props) {
  const squares = orientation === 'w' ? SQUARES : [...SQUARES].reverse()
  const initialSquare = orientation === 'w' ? 'e2' : 'e7'
  const [focus, setFocus] = useState<Square>(initialSquare)
  const [selected, setSelected] = useState<Square | null>(null)
  const [promotion, setPromotion] = useState<Move[] | null>(null)
  const [notice, setNotice] = useState('')
  const [ghost, setGhost] = useState<{ square: Square; x: number; y: number } | null>(null)
  const buttons = useRef(new Map<Square, HTMLButtonElement>())
  const pointer = useRef<Pointer | null>(null)
  useEffect(() => { buttons.current.get(initialSquare)?.focus({ preventScroll: true }) }, [initialSquare])
  const available = editable && draft.length < limit
  const possible = available ? legal : []
  const source = available ? ghost?.square ?? selected : null
  const last = chess.history({ verbose: true }).at(-1)
  const check = chess.inCheck() ? kingSquare(chess, chess.turn()) : null

  function append(move: Move) {
    onPick(move.lan)
    setNotice(`${move.san} added at rank ${draft.length + 1}.`)
  }

  function pick(from: Square, to: Square) {
    setSelected(null)
    const legalAtTarget = possible.filter(move => move.from === from && move.to === to)
    if (!legalAtTarget.length) { if (from !== to) setNotice('Not a legal move.'); return }
    const unpicked = legalAtTarget.filter(move => !draft.includes(move.lan))
    if (!unpicked.length) { setNotice('Already ranked.'); return }
    if (legalAtTarget.some(move => move.promotion)) { setPromotion(unpicked); return }
    append(unpicked[0])
  }

  function activate(square: Square) {
    if (!available) return
    if (selected && possible.some(move => move.from === selected && move.to === square)) pick(selected, square)
    else if (selected === square) setSelected(null)
    else {
      setSelected(possible.some(move => move.from === square) ? square : null)
      if (selected && !chess.get(square)) setNotice('Not a legal move.')
    }
  }

  function moveFocus(event: KeyboardEvent<HTMLButtonElement>, square: Square) {
    if (event.key === 'Escape') { setSelected(null); return }
    const directions: Record<string, number> = { ArrowUp: -8, ArrowDown: 8, ArrowLeft: -1, ArrowRight: 1 }
    const delta = Object.hasOwn(directions, event.key) ? directions[event.key] : undefined
    if (delta === undefined) return
    event.preventDefault()
    const index = squares.indexOf(square)
    const next = index + delta
    if (next < 0 || next >= squares.length || (Math.abs(delta) === 1 && Math.floor(next / 8) !== Math.floor(index / 8))) return
    buttons.current.get(squares[next])?.focus({ preventScroll: true })
  }

  function squareFrom(element: Element | null, board: HTMLElement) {
    const hit = element?.closest<HTMLButtonElement>('button[data-square]')
    return hit && board.contains(hit) ? hit.dataset.square as Square : null
  }

  function press(event: PointerEvent<HTMLDivElement>) {
    if (!available || event.button !== 0 || !event.isPrimary || pointer.current) return
    const from = squareFrom(event.target as Element, event.currentTarget)
    if (!from) return
    pointer.current = { id: event.pointerId, from, x: event.clientX, y: event.clientY, dragged: false }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function drag(event: PointerEvent<HTMLDivElement>) {
    const active = pointer.current
    if (!active || active.id !== event.pointerId || !available || !possible.some(move => move.from === active.from)) return
    if (!active.dragged && Math.hypot(event.clientX - active.x, event.clientY - active.y) < 6) return
    active.dragged = true
    const bounds = event.currentTarget.getBoundingClientRect()
    setGhost({ square: active.from, x: event.clientX - bounds.left, y: event.clientY - bounds.top })
  }

  function release(event: PointerEvent<HTMLDivElement>, canceled = false) {
    const active = pointer.current
    if (!active || active.id !== event.pointerId) return
    pointer.current = null
    setGhost(null)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    if (canceled || !available) { setSelected(null); return }
    const to = squareFrom(document.elementFromPoint(event.clientX, event.clientY), event.currentTarget)
    if (active.dragged) {
      if (to) pick(active.from, to)
      else setSelected(null)
    } else if (to === active.from) activate(to)
  }

  return <div className="chess-board-stage"><div className="chess-board-wrap">
    <div className="chess-trainer-board" role="group" aria-label="Chess board" aria-describedby="trainer-board-keys" data-fen={chess.fen()}
      onPointerDown={press} onPointerMove={drag} onPointerUp={release} onPointerCancel={event => release(event, true)}>
      {squares.map((square, index) => {
        const piece = chess.get(square)
        const light = (index + Math.floor(index / 8)) % 2 === 0
        const target = possible.some(move => move.from === source && move.to === square)
        return <button key={square} ref={element => { if (element) buttons.current.set(square, element); else buttons.current.delete(square) }}
          type="button" data-square={square} className="chess-trainer-square" data-tone={light ? 'light' : 'dark'} data-selected={source === square}
          data-last={last?.from === square || last?.to === square} data-target={target} data-capture={Boolean(target && piece)}
          data-check={square === check} data-ghost={ghost?.square === square} tabIndex={focus === square ? 0 : -1}
          aria-pressed={possible.some(move => move.from === square) ? source === square : undefined}
          aria-label={`${square}, ${piece ? `${piece.color === 'w' ? 'White' : 'Black'} ${pieceNames[piece.type]}` : 'empty'}${target ? ', legal target' : ''}`}
          onFocus={() => setFocus(square)} onKeyDown={event => moveFocus(event, square)} onClick={event => { if (event.detail === 0) activate(square) }}>
          <Piece piece={piece} square={square} />
          {index >= 56 && <small className="trainer-file" aria-hidden="true">{square[0]}</small>}
          {index % 8 === 0 && <small className="trainer-row" aria-hidden="true">{square[1]}</small>}
        </button>
      })}
      {ghost && <span aria-hidden="true" className="chess-trainer-ghost" style={{ left: ghost.x, top: ghost.y }}><Piece piece={chess.get(ghost.square)} square={ghost.square} /></span>}
    </div>
    <span className="chess-trainer-sr" id="trainer-board-keys">Use arrow keys to navigate, Enter or Space to select a piece and its target.</span>
    <span className="chess-trainer-sr" role="status">{notice}</span>
    {promotion && <Promotion moves={promotion} choose={move => { append(move); setPromotion(null); buttons.current.get(move.to)?.focus({ preventScroll: true }) }}
      close={() => { setPromotion(null); buttons.current.get(focus)?.focus({ preventScroll: true }) }} />}
  </div></div>
}
