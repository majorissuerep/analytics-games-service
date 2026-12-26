import { expect, test, type FrameLocator, type Page, type TestInfo } from '@playwright/test'
import { Chess } from 'chess.js'
import { TRAINER_PURPOSE, type TrainerBenchmark } from '../../games/chess/trainer'
import { captureExperience, expectActionReady, overflowIssues } from './helpers/experience'

const KIWIPETE = 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1'
const ANALYSE = '/api/chess/analyse'
const SIZE = { width: 1280, height: 900 }
const NARROW = [{ width: 390, height: 844 }, { width: 320, height: 640 }]
const dock = ['↶ Undo', 'Leave game']
const blackPicks = ['e7e5', 'c7c5', 'd7d5', 'a7a5', 'h7h5']
const whitePicks = ['d2d4', 'g1f3', 'b1c3', 'f1c4', 'a2a4']

const windowFor = (page: Page) => page.locator('[data-window-id="game:chess"]:visible')
const button = (frame: FrameLocator, name: string) => frame.getByRole('button', { name, exact: true })
const square = (frame: FrameLocator, name: string) => frame.locator(`#analytics-chess-board-square-${name}`)
const details = (frame: FrameLocator) => frame.locator('[data-scroll-owner="chess-utility-details"]')
const pendingList = (frame: FrameLocator) => frame.getByRole('list', { name: 'Your ranking', exact: true })
const panel = (frame: FrameLocator) => frame.getByRole('region', { name: 'Candidate ranking' })
const feedback = (frame: FrameLocator) => frame.getByRole('region', { name: 'Position feedback' })

async function openTrainer(page: Page) {
  await page.setViewportSize(SIZE)
  await page.goto('/')
  const welcome = page.locator('[data-window-id="system:welcome"]:visible')
  await expect(welcome).toBeVisible()
  await welcome.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('button', { name: 'Open Chess', exact: true }).dblclick()
  const iframe = windowFor(page).locator('iframe[title="Chess"]')
  await expect(iframe).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
  const frame = windowFor(page).frameLocator('iframe[title="Chess"]')
  await button(frame, 'Candidate trainer').click()
  await expectActionReady(button(frame, 'Start candidate trainer'))
  await button(frame, 'Start candidate trainer').click()
  return frame
}

async function boardMove(frame: FrameLocator, uci: string, touch = false) {
  for (const target of [uci.slice(0, 2), uci.slice(2, 4)]) {
    if (touch) await square(frame, target).tap()
    else await square(frame, target).click()
  }
}
async function pick(frame: FrameLocator, uci: string) {
  await frame.getByRole('combobox', { name: 'Legal candidates', exact: true }).selectOption(uci)
  await button(frame, 'Add candidate').click()
}
async function play(frame: FrameLocator, uci: string) {
  await frame.getByRole('combobox', { name: 'Legal moves', exact: true }).selectOption(uci)
  await button(frame, 'Play move').click()
}
async function rank(frame: FrameLocator, choices: string[]) {
  for (const uci of choices) await pick(frame, uci)
}
async function order(list: ReturnType<typeof pendingList>) {
  return list.locator('li').evaluateAll(rows => rows.map(row => row.getAttribute('data-uci')))
}
async function ready(frame: FrameLocator, ...names: string[]) {
  for (const name of names) await expectActionReady(button(frame, name))
  await expect.poll(() => overflowIssues(frame.locator('.chess-app'), { allow: ['chess-utility-details'] })).toEqual([])
  expect(await details(frame).evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  const board = (await frame.locator('.chess-board-wrap').boundingBox())!
  expect(Math.min(board.width, board.height), 'readable board alongside detail and dock').toBeGreaterThanOrEqual(192)
}
async function sessionCount(frame: FrameLocator, label: string, count: number) {
  const item = frame.locator('.chess-trainer-metrics > div').filter({ has: frame.getByText(label, { exact: true }) })
  await expect(item.locator('dd')).toHaveText(String(count))
}
async function snapshot(page: Page, info: TestInfo, scenario: string, state: string, window = 'requested1000x760') {
  await captureExperience(page, info, scenario, state, window)
}

function watchEngines(page: Page) {
  const calls: { fen: string; purpose?: string; replay?: unknown }[] = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (request.method() === 'POST' && (path === ANALYSE || /\/api\/chess-models\/[^/]+\/move$/.test(path))) calls.push(request.postDataJSON())
  })
  return calls
}

function assertComplete(response: TrainerBenchmark, chess: Chess) {
  expect(response.fen).toBe(chess.fen())
  expect(Number.isInteger(response.depth)).toBe(true)
  expect(response.depth).toBeGreaterThan(0)
  expect(response.moves.map(move => move.uci).sort()).toEqual(chess.moves({ verbose: true }).map(move => move.lan).sort())
  for (const { score } of response.moves) expect(score).toEqual({ kind: expect.stringMatching(/^(cp|mate)$/), value: expect.any(Number) })
}

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem('analytics-games.analytics-consent.v1', 'denied'))
})

test('rank blind in the real XP window, score both sides, then switch back to free live hints', async ({ page }, info) => {
  test.setTimeout(60_000)
  const calls = watchEngines(page)
  const frame = await openTrainer(page)
  const gameWindow = windowFor(page)
  const bounds = (await gameWindow.boundingBox())!
  expect([bounds.width, bounds.height]).toEqual([1000, 760])
  await expect(gameWindow.locator('.title-bar')).toHaveCSS('background-image', /gradient/)
  await expect(frame.getByRole('heading', { name: 'White to move' })).toBeVisible()
  await expect(frame.getByRole('heading', { name: /Rank candidates/ })).toHaveCount(0)
  await snapshot(page, info, 'trainer-journey', 'opening-no-rank')
  await boardMove(frame, 'e2e4')
  await expect(frame.getByRole('heading', { name: 'Black to move' })).toBeVisible()
  await expect(button(frame, 'Submit ranking')).toBeDisabled()
  await boardMove(frame, blackPicks[0])
  await boardMove(frame, blackPicks[0])
  expect(await order(pendingList(frame))).toEqual([blackPicks[0]])
  await rank(frame, blackPicks.slice(1))
  await button(frame, 'Move c5 up').click()
  await button(frame, 'Remove h5').click()
  await expect(button(frame, 'Submit ranking')).toBeDisabled()
  await pick(frame, 'h7h5')
  const lockedOrder = ['c7c5', 'e7e5', 'd7d5', 'a7a5', 'h7h5']
  expect(await order(pendingList(frame))).toEqual(lockedOrder)
  await expect(square(frame, 'e4').locator('[data-piece="wP"]')).toHaveCount(1)
  await expect(square(frame, 'c7').locator('[data-piece="bP"]')).toHaveCount(1)
  await expect(frame.locator('.chess-suggestion,.chess-hover-card,[aria-label="Position feedback"]')).toHaveCount(0)
  expect(calls).toEqual([])
  await ready(frame, 'Submit ranking', ...dock)
  await snapshot(page, info, 'trainer-journey', 'blind-board-and-edited-order')

  await button(frame, 'Submit ranking').click()
  await expect(feedback(frame)).toBeVisible({ timeout: 25_000 })
  expect(calls).toEqual([{ fen: new Chess().move('e4').after, purpose: TRAINER_PURPOSE }])
  await expect(feedback(frame)).toContainText('Black perspective')
  expect(await order(feedback(frame).getByRole('list', { name: 'Your scored ranking' }))).toEqual(lockedOrder)
  const engineTop = await order(feedback(frame).getByRole('list', { name: 'Engine top moves' }))
  expect(engineTop).toHaveLength(5)
  const outside = lockedOrder.find(uci => !engineTop.includes(uci))!
  expect(outside).toBeTruthy()
  await expect(feedback(frame).locator(`li[data-uci="${outside}"]`)).toContainText(/Score .* · Engine #([6-9]|[12]\d)/)
  await expect(square(frame, 'c7').locator('[data-piece="bP"]')).toHaveCount(1)
  await snapshot(page, info, 'trainer-journey', 'black-feedback-off-list-scored')
  await boardMove(frame, 'e7e6') // Not among the submitted moves.
  await expect(frame.getByRole('heading', { name: 'White to move' })).toBeVisible()
  await expect(feedback(frame)).toHaveCount(0)
  expect(calls).toHaveLength(1)
  await rank(frame, whitePicks)
  await button(frame, 'Submit ranking').click()
  await expect(feedback(frame)).toContainText('White perspective', { timeout: 25_000 })
  await button(frame, 'Session').click()
  await sessionCount(frame, 'Scored positions', 2)
  await sessionCount(frame, 'Scored candidates', 10)
  await sessionCount(frame, 'Unscored positions', 0)
  const thresholds = frame.getByRole('table', { name: 'Cumulative hit rates' })
  await expect(thresholds.locator('tbody tr')).toHaveCount(10)
  await expect(thresholds.locator('tbody tr').first()).toContainText(/0\.1.*\/2.*\/2.*\/10/)
  await ready(frame, ...dock)
  await snapshot(page, info, 'trainer-journey', 'session-2-positions-10-candidates')
  await gameWindow.getByRole('button', { name: 'Maximize', exact: true }).click()
  await expect(gameWindow.getByRole('button', { name: 'Restore', exact: true })).toBeVisible()
  await ready(frame, 'Ranking', 'Session', 'Moves', ...dock)
  await snapshot(page, info, 'trainer-journey', 'session-maximized', 'maximized')
  await gameWindow.getByRole('button', { name: 'Restore', exact: true }).click()
  expect((await gameWindow.boundingBox())!.width).toBe(1000)
  await ready(frame, 'Ranking', 'Session', 'Moves', ...dock)
  await snapshot(page, info, 'trainer-journey', 'session-restored')
  const resize = page.locator('.desktop-rnd-window').filter({ has: gameWindow }).locator('[style*="cursor: se-resize"]')
  const corner = (await resize.boundingBox())!
  const x = corner.x + corner.width / 2, y = corner.y + corner.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 178, y - 166, { steps: 10 })
  await page.mouse.up()
  await expect.poll(async () => (await gameWindow.boundingBox())!.width).toBeLessThan(900)
  await ready(frame, 'Ranking', 'Session', 'Moves', ...dock)
  await snapshot(page, info, 'trainer-journey', 'session-resized', 'manually-resized')
  console.log('TRAINER_JOURNEY', JSON.stringify({ window: [bounds.width, bounds.height], resized: await gameWindow.boundingBox(), lockedOrder, engineTop, outside, scored: 2, candidates: 10 }))

  await button(frame, 'Leave game').click()
  await button(frame, 'Free both sides').click()
  await frame.getByLabel('Analysis engine', { exact: true }).selectOption('builtin-stockfish-18')
  await button(frame, 'Play both sides · free moves').click()
  await expect(frame.locator('.chess-suggestion').first()).toBeVisible({ timeout: 25_000 })
  await expect(button(frame, 'Submit ranking')).toHaveCount(0)
  await boardMove(frame, 'd2d4')
  await expect(frame.getByRole('heading', { name: 'Black to move' })).toBeVisible()
  await expect(frame.locator('.chess-suggestion').first()).toBeVisible({ timeout: 25_000 })
  await snapshot(page, info, 'trainer-journey', 'free-both-sides-still-live')
})

test('real route covers all 48 legal roots and a streamed disconnect allows a fresh request', async ({ page, request }, info) => {
  test.setTimeout(55_000)
  const chess = new Chess(KIWIPETE)
  const frame = await openTrainer(page)
  const observation = await frame.locator('html').evaluate(async (_, { fen, purpose, url }) => {
    const controller = new AbortController(), started = performance.now()
    const data = JSON.stringify({ purpose, fen })
    const response = await fetch(url, { method: 'POST', body: data, headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' }, signal: controller.signal })
    if (!response.ok || !response.body) throw Error('Trainer progress stream unavailable')
    const reader = response.body.getReader(), decoder = new TextDecoder()
    let received = ''
    while (!received.includes('"stage":"thinking"')) {
      const part = await reader.read()
      if (part.done) throw Error('Stream ended before trainer search')
      received += decoder.decode(part.value, { stream: true })
    }
    const resultBeforeAbort = received.includes('event: result')
    controller.abort()
    await reader.cancel().catch(() => undefined)
    const afterAbort = performance.now()
    const next = await fetch(url, { method: 'POST', body: data, headers: { 'Content-Type': 'application/json' } })
    return { resultBeforeAbort, signalAborted: controller.signal.aborted, abortMs: afterAbort - started, replacementMs: performance.now() - afterAbort, reply: await next.json(), status: next.status }
  }, { fen: KIWIPETE, purpose: TRAINER_PURPOSE, url: ANALYSE })
  expect(observation).toMatchObject({ resultBeforeAbort: false, signalAborted: true, status: 200 })
  expect(observation.replacementMs).toBeLessThan(10_000)
  assertComplete(observation.reply, chess)
  expect(observation.reply.moves).toHaveLength(48)
  const again = await request.post(ANALYSE, { data: { purpose: TRAINER_PURPOSE, fen: KIWIPETE } })
  expect(again.status()).toBe(200)
  expect(await again.json()).toEqual(observation.reply)
  const log = { ...observation, scope: 'Real local HTTP and Stockfish; controlled route/runtime tests establish stop and cleanup ownership, not Preview instance routing.' }
  await info.attach('trainer-full-root-and-http-abort', { body: JSON.stringify(log, null, 2), contentType: 'application/json' })
  console.log('TRAINER_HTTP', JSON.stringify({ ...log, reply: { depth: observation.reply.depth, roots: observation.reply.moves.length } }))
})

test('real scoring supports a single reply and checkmate; no sample means no hit rate', async ({ page }, info) => {
  test.setTimeout(120_000)
  const calls = watchEngines(page)
  const frame = await openTrainer(page)
  await button(frame, 'Session').click()
  await sessionCount(frame, 'Scored positions', 0)
  await expect(frame.getByText('No scored positions yet.')).toBeVisible()
  await expect(frame.getByRole('table').locator('[aria-label="No scored samples"]')).toHaveCount(30)
  await snapshot(page, info, 'trainer-edges', 'zero-sample-session')
  const game = new Chess()
  await boardMove(frame, game.move('e4').lan)
  for (const san of 'e5 Nf3 Nc6 Bc4 d6 Nc3 Bg4 Nxe5 Bxd1 Bxf7+ Ke7 Nd5#'.split(' ')) {
    const choices = game.moves({ verbose: true }).slice(0, 5).map(move => move.lan)
    if (choices.length === 1) {
      expect(choices).toEqual(['e8e7'])
      await expect(frame.getByText('Rank every legal move.', { exact: false })).toBeVisible()
    }
    await rank(frame, choices)
    if (choices.length === 1) await snapshot(page, info, 'trainer-edges', 'black-in-check-one-legal-candidate')
    await button(frame, 'Submit ranking').click()
    await expect(feedback(frame)).toBeVisible({ timeout: 25_000 })
    if (choices.length === 1) {
      await expect(feedback(frame).getByRole('heading', { name: 'Engine top 1 Loss vs #1' })).toHaveCount(1)
      await snapshot(page, info, 'trainer-edges', 'forced-reply-scored')
    }
    await play(frame, game.move(san).lan)
  }
  expect(calls).toHaveLength(12)
  expect(calls.some(call => call.replay)).toBe(true)
  await expect(frame.getByRole('heading', { name: /Checkmate/i })).toBeVisible()
  await expect(button(frame, 'Submit ranking')).toHaveCount(0)
  await expect(frame.getByRole('combobox', { name: 'Legal moves' })).toHaveCount(0)
  await ready(frame, 'Session', ...dock)
  await snapshot(page, info, 'trainer-edges', 'terminal-no-request')
  await button(frame, 'Session').click()
  await sessionCount(frame, 'Scored positions', 12)
  await sessionCount(frame, 'Scored candidates', 56)
  await snapshot(page, info, 'trainer-edges', 'terminal-session-preserved')
  console.log('TRAINER_EDGE', JSON.stringify({ forcedReplies: 1, samples: 12, candidates: 56, terminal: 'checkmate', requestAfterTerminal: false }))
})

test('rank distinct underpromotions on the board and through the legal move picker', async ({ page }, info) => {
  test.setTimeout(95_000)
  const frame = await openTrainer(page)
  const game = new Chess()
  await boardMove(frame, game.move('a4').lan)
  for (const san of 'h5 a5 h4 a6 h3 axb7 hxg2'.split(' ')) {
    await rank(frame, game.moves({ verbose: true }).slice(0, 5).map(move => move.lan))
    await button(frame, 'Submit ranking').click()
    await expect(feedback(frame)).toBeVisible({ timeout: 25_000 })
    await play(frame, game.move(san).lan)
  }
  await boardMove(frame, 'b7a8')
  const promotion = frame.getByRole('dialog', { name: 'Choose promotion piece' })
  await expect(promotion).toBeVisible()
  await promotion.getByRole('button', { name: /Knight/ }).click()
  await rank(frame, ['b7a8b', 'b7a8r', 'b7a8q', 'b7c8n'])
  expect(await order(pendingList(frame))).toEqual(['b7a8n', 'b7a8b', 'b7a8r', 'b7a8q', 'b7c8n'])
  await expect(square(frame, 'b7').locator('[data-piece="wP"]')).toHaveCount(1)
  await expect(square(frame, 'a8').locator('[data-piece="bR"]')).toHaveCount(1)
  await snapshot(page, info, 'trainer-edges', 'four-distinct-promotions-still-blind')
  await button(frame, 'Submit ranking').click()
  await expect(feedback(frame)).toBeVisible({ timeout: 25_000 })
  await play(frame, 'b7a8n')
  await expect(square(frame, 'a8').locator('[data-piece="wN"]')).toHaveCount(1)
  await expect(frame.getByRole('heading', { name: 'Black to move' })).toBeVisible()
  await snapshot(page, info, 'trainer-edges', 'underpromotion-played-after-scoring')
})

type HeldRequest = { fen: string; aborted: boolean; resolve: (response: Response) => void }
declare global {
  interface Window { heldTrainer?: HeldRequest[]; trainerAbortEvents?: number }
}
async function holdTrainer(page: Page) {
  await page.addInitScript(() => {
    window.heldTrainer = []
    window.trainerAbortEvents = 0
    window.addEventListener('message', event => {
      if (event.origin === location.origin && event.data === 'trainer-fixture-abort') window.trainerAbortEvents!++
    })
    const original = window.fetch.bind(window)
    window.fetch = (url, options) => {
      if (!String(url).endsWith('/api/chess/analyse')) return original(url, options)
      const input = JSON.parse(String(options?.body))
      if (input.purpose !== 'candidate-trainer') return original(url, options)
      return new Promise<Response>(resolve => {
        const item = { fen: input.fen, aborted: Boolean(options?.signal?.aborted), resolve }
        window.heldTrainer!.push(item)
        options?.signal?.addEventListener('abort', () => {
          item.aborted = true
          window.top?.postMessage('trainer-fixture-abort', location.origin)
        }, { once: true })
      })
    }
  })
}
const pending = (frame: FrameLocator) => frame.locator('html').evaluate(() => window.heldTrainer!.map(({ fen, aborted }) => ({ fen, aborted })))
async function pendingCount(frame: FrameLocator, count: number) { await expect.poll(async () => (await pending(frame)).length).toBe(count) }
async function finish(frame: FrameLocator, index: number, fail = false) {
  const chess = new Chess((await pending(frame))[index].fen)
  const result: TrainerBenchmark = { fen: chess.fen(), depth: index + 5, moves: chess.moves({ verbose: true }).map((move, rank) => ({ uci: move.lan, score: { kind: 'cp', value: 40 - rank * 10 } })) }
  await frame.locator('html').evaluate((_, { index, fail, result }) => {
    const progress = 'event: progress\ndata: {"stage":"thinking","message":"STALE FIXTURE PROGRESS"}\n\n'
    const end = fail ? 'event: error\ndata: {"error":"Scoring service unavailable. Retry scoring."}\n\n' : `event: result\ndata: ${JSON.stringify(result)}\n\n`
    window.heldTrainer![index].resolve(new Response(progress + end, { headers: { 'content-type': 'text/event-stream' } }))
  }, { index, fail, result })
}

test.describe('trainer narrow recovery and accessible input', () => {
  test.use({ hasTouch: true })

  test('every recovery action is hittable before scrolling and only an explicit skip changes counts', async ({ page }, info) => {
    test.setTimeout(105_000)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.addInitScript(() => localStorage.setItem('analytics-games.material.v1', 'solid'))
    await holdTrainer(page)
    const frame = await openTrainer(page)
    await expect(frame.locator('html')).toHaveAttribute('data-ui-material', 'solid')
    await expect(frame.locator('.chess-sidebar')).toHaveCSS('backdrop-filter', 'none')
    await page.setViewportSize(NARROW[0])
    await boardMove(frame, 'e2e4', true)
    await boardMove(frame, blackPicks[0], true)
    await boardMove(frame, blackPicks[1], true)
    await rank(frame, blackPicks.slice(2))
    // Keyboard reorder on a touch-capable layout must not play the candidate.
    await button(frame, 'Move c5 up').press('Enter')
    const ranked = [blackPicks[1], blackPicks[0], ...blackPicks.slice(2)]
    expect(await order(pendingList(frame))).toEqual(ranked)
    for (const viewport of NARROW) {
      await page.setViewportSize(viewport)
      await ready(frame, 'Submit ranking', ...dock)
      await snapshot(page, info, 'trainer-recovery', `submit-hittable-${viewport.width}`, 'clamped')
    }
    await button(frame, 'Submit ranking').press('Enter')
    await pendingCount(frame, 1)
    await expect(button(frame, 'Cancel scoring')).toBeFocused()
    await expect(frame.getByRole('progressbar')).toHaveAttribute('data-determinate', 'false')
    await expect(frame.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow', /.+/)
    await expect(frame.getByRole('timer', { name: 'Elapsed time' })).toHaveText(/^[1-9]\d*s$/)
    for (const viewport of NARROW) {
      await page.setViewportSize(viewport)
      await ready(frame, 'Cancel scoring', ...dock)
      await expectActionReady(frame.getByRole('progressbar'))
      await snapshot(page, info, 'trainer-recovery', `scoped-scoring-${viewport.width}`, 'clamped')
    }
    await button(frame, 'Session').click()
    await expect(frame.getByRole('timer', { name: 'Elapsed time' })).toHaveText(/^[1-9]\d*s$/)
    await sessionCount(frame, 'Unscored positions', 0)
    await button(frame, 'Cancel scoring').click()
    expect((await pending(frame))[0].aborted).toBe(true)
    for (const viewport of NARROW) {
      await page.setViewportSize(viewport)
      await ready(frame, 'Retry scoring', 'Continue unscored', ...dock)
      await snapshot(page, info, 'trainer-recovery', `cancel-retry-skip-${viewport.width}`, 'clamped')
    }
    expect(await order(pendingList(frame))).toEqual(ranked)
    await button(frame, 'Retry scoring').click()
    await pendingCount(frame, 2)
    expect((await pending(frame))[1].fen).toEqual((await pending(frame))[0].fen)
    await finish(frame, 0)
    await expect(feedback(frame)).toHaveCount(0)
    await expect(frame.getByText('STALE FIXTURE PROGRESS')).toHaveCount(0)
    await finish(frame, 1, true)
    await expect(panel(frame).getByRole('alert')).toContainText('Scoring service unavailable.')
    await button(frame, 'Session').click()
    await sessionCount(frame, 'Scored positions', 0)
    await sessionCount(frame, 'Unscored positions', 0)
    expect(await details(frame).evaluate(node => {
      node.scrollTop = node.scrollHeight
      return node.scrollTop > 0 && window.scrollY === 0
    })).toBe(true)
    for (const viewport of NARROW) {
      await page.setViewportSize(viewport)
      await ready(frame, 'Retry scoring', 'Continue unscored', ...dock)
      await snapshot(page, info, 'trainer-recovery', `failure-actions-with-session-scrolled-${viewport.width}`, 'clamped')
    }
    await button(frame, 'Retry scoring').click()
    await pendingCount(frame, 3)
    await finish(frame, 2)
    await expect(feedback(frame)).toContainText('Depth 7')
    expect(await order(feedback(frame).getByRole('list', { name: 'Your scored ranking' }))).toEqual(ranked)
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' })
    await expect(square(frame, 'a5')).toHaveCSS('forced-color-adjust', 'none')
    const emptySquareColor = (id: string) => square(frame, id).evaluate(node => getComputedStyle(node).backgroundColor)
    expect(await emptySquareColor('a5')).not.toBe(await emptySquareColor('b5'))
    await ready(frame, ...dock)
    await snapshot(page, info, 'trainer-recovery', 'fresh-result-solid-forced-colors', 'clamped')
    await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'reduce' })
    // Use the native selector with the keyboard; changing a selection alone must not play it.
    await frame.getByRole('combobox', { name: 'Legal moves', exact: true }).press('ArrowDown')
    await expect(frame.getByRole('heading', { name: 'Black to move' })).toBeVisible()
    await button(frame, 'Play move').press('Enter')
    await expect(frame.getByRole('heading', { name: 'White to move' })).toBeVisible()
    await rank(frame, whitePicks)
    await button(frame, 'Submit ranking').click()
    await pendingCount(frame, 4)
    await frame.locator('html').evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
    expect((await pending(frame))[3].aborted).toBe(true)
    await finish(frame, 3, true)
    await expect(panel(frame).getByRole('alert')).toContainText('Scoring canceled')
    await button(frame, 'Continue unscored').click()
    await expect(panel(frame).getByRole('status')).toContainText('Position left unscored')
    await button(frame, 'Session').click()
    await sessionCount(frame, 'Scored positions', 1)
    await sessionCount(frame, 'Unscored positions', 1)
    await snapshot(page, info, 'trainer-recovery', 'one-explicit-skip', 'clamped')
    await button(frame, 'Ranking').click()
    await play(frame, 'd2d4')
    await button(frame, '↶ Undo').click()
    await expect(panel(frame).getByRole('status')).toContainText('Position left unscored')
    await button(frame, 'Session').click()
    await sessionCount(frame, 'Unscored positions', 1)
    await snapshot(page, info, 'trainer-recovery', 'undo-retains-restored-skip-once', 'clamped')
    await button(frame, '↶ Undo').click()
    await expect(feedback(frame)).toContainText('Depth 7')
    await button(frame, 'Session').click()
    await sessionCount(frame, 'Scored positions', 1)
    await sessionCount(frame, 'Unscored positions', 0)
    await snapshot(page, info, 'trainer-recovery', 'undo-removes-abandoned-skip-retains-restored-score', 'clamped')
    await button(frame, 'Ranking').click()
    await play(frame, 'e7e6')
    await expect(feedback(frame)).toHaveCount(0)
    await rank(frame, whitePicks)
    await button(frame, 'Submit ranking').click()
    await pendingCount(frame, 5)
    await button(frame, '↶ Undo').click()
    expect((await pending(frame))[4].aborted).toBe(true)
    await play(frame, 'e7e6')
    await rank(frame, whitePicks)
    await button(frame, 'Submit ranking').click()
    await pendingCount(frame, 6)
    expect((await pending(frame))[4].fen).toBe((await pending(frame))[5].fen)
    await finish(frame, 4)
    await expect(feedback(frame)).toHaveCount(0)
    await button(frame, 'New game').click()
    expect((await pending(frame))[5].aborted).toBe(true)
    await finish(frame, 5)
    await button(frame, 'Start candidate trainer').click()
    await button(frame, 'Session').click()
    await sessionCount(frame, 'Scored positions', 0)
    await sessionCount(frame, 'Unscored positions', 0)
    await button(frame, 'Ranking').click()
    await boardMove(frame, 'e2e4')
    await rank(frame, blackPicks)
    await button(frame, 'Submit ranking').click()
    await pendingCount(frame, 7)
    await button(frame, 'Cancel scoring').click()
    await button(frame, 'Continue unscored').click()
    await button(frame, 'Session').click()
    await sessionCount(frame, 'Scored positions', 0)
    await sessionCount(frame, 'Unscored positions', 1)
    await expect(frame.getByRole('table').locator('[aria-label="No scored samples"]')).toHaveCount(30)
    await snapshot(page, info, 'trainer-recovery', 'skip-only-no-scored-rates', 'clamped')
    await button(frame, '↶ Undo').click()
    await expect(frame.getByRole('heading', { name: 'White to move' })).toBeVisible()
    await expect(button(frame, 'Submit ranking')).toHaveCount(0)
    await expect(button(frame, '↶ Undo')).toHaveCount(0)
    await button(frame, 'Session').click()
    await sessionCount(frame, 'Unscored positions', 0)
    await snapshot(page, info, 'trainer-recovery', 'undo-restores-opening-no-ranking', 'clamped')
    await boardMove(frame, 'e2e4')
    await expect(pendingList(frame)).toHaveCount(0)
    await rank(frame, blackPicks)
    await button(frame, 'Submit ranking').click()
    await pendingCount(frame, 8)
    const before = await page.evaluate(() => window.trainerAbortEvents!)
    await windowFor(page).getByRole('button', { name: 'Close', exact: true }).click()
    await expect(windowFor(page)).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => window.trainerAbortEvents!)).toBeGreaterThan(before)
    await snapshot(page, info, 'trainer-recovery', 'window-close-aborts', 'clamped')
    console.log('TRAINER_RECOVERY', JSON.stringify({ sizes: NARROW, verifiedBeforeAutoScroll: ['Submit ranking', 'Cancel scoring', 'Retry scoring', 'Continue unscored', ...dock], explicitSkips: 1, restoredSkipCount: 1, abandonedSkipCount: 0, retainedScores: 1, abortedOn: ['cancel', 'pagehide', 'undo', 'reset', 'close'] }))
  })
})
