import { expect, test, type FrameLocator, type Page, type TestInfo } from '@playwright/test'
import { Chess } from 'chess.js'
import { createHash } from 'node:crypto'
import type { TrainerEngine } from '../../games/chess/trainer'
import { captureExperience, expectActionReady, overflowIssues } from './helpers/experience'
import {
  captureWorkerCommands, controlEngine, exactResult, expectBlind, journal, observeTrainer, releaseTrainer, staleMessage, trackEngineWorkers,
} from './helpers/trainer-workers'

const SIZE = { width: 1280, height: 900 }
const ROOT = ['e2e4', 'd2d4', 'c2c4', 'g1f3']
const TEN = [...ROOT, 'a2a4', 'b2b4', 'f2f4', 'g2g4', 'h2h4', 'b1c3']
const gameWindow = (page: Page) => page.locator('[data-window-id="game:chess"]:visible')
const button = (frame: FrameLocator, name: string) => frame.getByRole('button', { name, exact: true })
const setting = (frame: FrameLocator, name: 'Engine' | 'Budget') => frame.getByRole('combobox', { name, exact: true })
const board = (frame: FrameLocator) => frame.locator('.chess-trainer-board')
const square = (frame: FrameLocator, name: string) => board(frame).locator(`button[data-square="${name}"]`)
const details = (frame: FrameLocator) => frame.locator('[data-scroll-owner="chess-utility-details"]')
const picks = (frame: FrameLocator) => frame.getByRole('list', { name: 'Your ranking', exact: true })
const scored = (frame: FrameLocator) => frame.getByRole('list', { name: 'Your scored ranking', exact: true })
const pending = (frame: FrameLocator) => frame.getByRole('list', { name: 'Pending positions', exact: true })
const dock = (frame: FrameLocator) => frame.getByRole('complementary', { name: 'Trainer controls' })
const path = (frame: FrameLocator, name: string) => frame.getByLabel(`Current path: ${name}`, { exact: true })
const feedback = (frame: FrameLocator) => frame.getByRole('region', { name: 'Position feedback' })

async function open(page: Page, size = SIZE) {
  await page.setViewportSize(size)
  await page.goto('/')
  await page.locator('[data-window-id="system:welcome"]:visible').getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('button', { name: 'Open Chess', exact: true }).dblclick()
  await expect(gameWindow(page).locator('iframe[title="Chess"]')).toHaveAttribute('aria-busy', 'false', { timeout: 15_000 })
  return gameWindow(page).frameLocator('iframe[title="Chess"]')
}

async function setup(frame: FrameLocator, seconds: number, engine: TrainerEngine = 'stockfish-18-lite') {
  await button(frame, 'Candidate trainer').click()
  await expectActionReady(setting(frame, 'Engine'))
  await expectActionReady(setting(frame, 'Budget'))
  await setting(frame, 'Engine').selectOption(engine)
  await setting(frame, 'Budget').selectOption(String(seconds))
  await expect(setting(frame, 'Budget').locator('option')).toHaveCount(30)
  await start(frame)
}

async function start(frame: FrameLocator) {
  await expectActionReady(button(frame, 'Start candidate trainer'))
  await button(frame, 'Start candidate trainer').click()
  await expect(board(frame)).toHaveAttribute('data-fen', new Chess().fen())
}

async function pick(frame: FrameLocator, lan: string, touch = false) {
  for (const name of [lan.slice(0, 2), lan.slice(2, 4)]) {
    if (touch) await square(frame, name).tap()
    else await square(frame, name).click()
  }
  if (lan[4]) {
    const name = { q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' }[lan[4]]!
    await frame.getByRole('dialog', { name: 'Promote pawn' }).getByRole('button', { name, exact: true }).click()
  }
}

async function drag(page: Page, frame: FrameLocator, lan: string) {
  const from = (await square(frame, lan.slice(0, 2)).boundingBox())!
  const to = (await square(frame, lan.slice(2, 4)).boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 })
  await expect(board(frame).locator('.chess-trainer-ghost')).toHaveCount(1)
  await page.mouse.up()
  await expect(board(frame).locator('.chess-trainer-ghost')).toHaveCount(0)
}

async function verifyOrder(list: ReturnType<typeof picks>, moves: string[]) {
  await expect(list.locator('li')).toHaveCount(moves.length)
  expect(await list.locator('li').evaluateAll(rows => rows.map(row => row.getAttribute('data-uci')))).toEqual(moves)
}

async function playQueued(frame: FrameLocator, lan: string) {
  await pick(frame, lan)
  await button(frame, 'Evaluate').click()
  await expect(scored(frame)).toBeVisible()
  await button(frame, 'Next position').click()
}

async function count(frame: FrameLocator, label: string, value: number) {
  await expect(frame.locator('.chess-trainer-metrics > div').filter({ has: frame.getByText(label, { exact: true }) }).locator('dd')).toHaveText(String(value))
}

async function visibleFocus(frame: FrameLocator, action: string) {
  const control = button(frame, action)
  await expect(control).toBeFocused()
  expect(await control.evaluate(node => node.matches(':focus-visible'))).toBe(true)
  await expect(control).toHaveCSS('outline-style', 'solid')
  await expect(control).toHaveCSS('outline-width', /^[23]px$/)
  await expect(control).toHaveCSS('outline-offset', '2px')
}

async function repeatCancel(page: Page, frame: FrameLocator, input: 'mouse' | 'touch') {
  const target = button(frame, 'Cancel')
  await expectActionReady(target)
  const { x, y, width, height } = (await target.boundingBox())!
  const press = (clickCount: number) => input === 'touch' ? page.touchscreen.tap(x + width / 2, y + height / 2)
    : page.mouse.click(x + width / 2, y + height / 2, { clickCount })
  await press(1)
  await expect(dock(frame).getByRole('alert')).toContainText('Search canceled')
  // A second press on the exact old coordinates is still the Cancel gesture,
  // even if its browser click count is 1 (as can happen with touch).
  await press(2)
  await expect(button(frame, 'Next position')).toHaveCount(0)
  await expect(dock(frame).getByRole('alert')).toContainText('Search canceled')
  await fixed(frame, ['Retry', 'Continue unscored'])
  for (const name of ['Retry', 'Continue unscored']) {
    const action = (await button(frame, name).boundingBox())!
    const overlap = Math.min(x + width, action.x + action.width) > Math.max(x, action.x)
      && Math.min(y + height, action.y + action.height) > Math.max(y, action.y)
    expect(overlap, `The original Cancel must not overlap ${name}`).toBe(false)
  }
}

async function fixed(frame: FrameLocator, actions: string[], settings = true) {
  for (const name of actions) await expectActionReady(button(frame, name))
  for (const name of ['Candidates', 'Feedback', 'Queue', 'Session', 'Leave game']) await expectActionReady(button(frame, name))
  if (settings) for (const name of ['Engine', 'Budget'] as const) await expectActionReady(setting(frame, name))
  expect(await overflowIssues(frame.locator('.chess-app'), { allow: ['chess-utility-details'] })).toEqual([])
  const panes = await details(frame).evaluate(node => ({ width: node.clientWidth, scrollWidth: node.scrollWidth, height: node.clientHeight }))
  expect(panes.scrollWidth).toBeLessThanOrEqual(panes.width)
  expect(panes.height, 'detail pane still has space in the compact dock').toBeGreaterThanOrEqual(60)
  const area = (await board(frame).boundingBox())!
  expect(Math.min(area.width, area.height)).toBeGreaterThanOrEqual(192)
  expect(Math.abs(area.width - area.height)).toBeLessThan(1)
  return { board: Math.round(area.width), detail: panes.height }
}

const snapshot = (page: Page, info: TestInfo, scenario: string, state: string, window = 'requested1000x760') => captureExperience(page, info, scenario, state, window)

function watchChessNetwork(page: Page) {
  const analyses: string[] = [], assets = new Set<string>()
  page.on('request', request => {
    const url = new URL(request.url())
    if (request.method() === 'POST' && /\/api\/chess\//.test(url.pathname)) analyses.push(url.pathname)
    if (/stockfish|\.nnue$/.test(url.pathname)) assets.add(url.pathname)
  })
  return { analyses, assets }
}

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem('analytics-games.analytics-consent.v1', 'denied'))
})

test('rank White and Black on unchanged boards, reveal once, then explore the real XP FIFO', async ({ page, context }, info) => {
  test.setTimeout(70_000)
  await observeTrainer(context)
  const net = watchChessNetwork(page)
  const frame = await open(page)
  const win = gameWindow(page)
  const initial = (await win.boundingBox())!
  expect([initial.width, initial.height]).toEqual([1000, 760])
  await expect(win.locator('.title-bar')).toHaveCSS('background-image', /gradient/)
  await setup(frame, 2)
  const originalFen = new Chess().fen()
  await expect(frame.getByRole('heading', { name: 'White to move' })).toBeVisible()
  await expect(button(frame, 'Evaluate')).toBeDisabled()
  await expect(frame.getByRole('combobox', { name: /legal candidates/i })).toHaveCount(0)
  await expect.poll(async () => (await journal(frame)).flatMap(job => job.received).map(event => event.kind)).toContain('thinking')
  expect((await journal(frame))[0].sent[0]).toMatchObject({ position: 'position startpos', fen: originalFen, roots: expect.any(Array) })
  await drag(page, frame, ROOT[0])
  for (const lan of ROOT.slice(1)) await pick(frame, lan)
  await pick(frame, ROOT[0])
  await pick(frame, 'e2e5')
  await verifyOrder(picks(frame), ROOT)
  await expect(board(frame)).toHaveAttribute('data-fen', originalFen)
  await expect(square(frame, 'e2').locator('[data-piece="wP"]')).toHaveCount(1)
  await expect(square(frame, 'e4').locator('[data-piece]')).toHaveCount(0)
  await expect(scored(frame)).toHaveCount(0)
  await expect(dock(frame)).toContainText('Analysis ready · still blind')
  expectBlind((await journal(frame))[0])
  await fixed(frame, ['Evaluate', 'Cancel'])
  await snapshot(page, info, 'trainer-queue', 'white-ranked-without-a-move')

  await button(frame, 'Evaluate').click()
  await verifyOrder(scored(frame), ROOT)
  exactResult((await journal(frame))[0], new Chess())
  const whiteGrade = await feedback(frame).innerText()
  await button(frame, 'Candidates').click()
  await button(frame, 'Move d4 up').click()
  await button(frame, 'Remove Nf3').click()
  await pick(frame, 'b1c3')
  await button(frame, 'Feedback').click()
  expect(await feedback(frame).innerText()).toBe(whiteGrade)
  await button(frame, 'Candidates').click()
  await button(frame, 'Move e4 up').click()
  await button(frame, 'Remove Nc3').click()
  await pick(frame, 'g1f3')
  await verifyOrder(picks(frame), ROOT)
  await setting(frame, 'Budget').selectOption('1')
  expect(await journal(frame)).toHaveLength(1)
  await expect(dock(frame)).toContainText('Settings apply to the next position')
  await button(frame, 'Next position').click()
  await expect(path(frame, 'e4')).toBeVisible()
  await expect(frame.getByRole('heading', { name: 'Black to move' })).toBeVisible()
  await expect(square(frame, 'e4')).toHaveAttribute('data-last', 'true')
  await button(frame, 'Queue').click()
  await expect(pending(frame).locator('li b')).toHaveText(['d4', 'c4', 'Nf3'])
  for (const lan of ['e7e6', 'd7d6']) await pick(frame, lan)
  await button(frame, 'Evaluate').click()
  await verifyOrder(scored(frame), ['e7e6', 'd7d6'])
  const e4 = new Chess(); e4.move('e4')
  const black = exactResult((await journal(frame))[1], e4)
  expect(black).toMatchObject({ position: 'position startpos moves e2e4', search: { seconds: 1 } })
  const offList = black.benchmark.moves.findIndex(move => move.uci === 'd7d6') + 1
  await expect(scored(frame).locator('[data-uci="d7d6"]')).toContainText(`Engine #${offList}`)
  await expect(feedback(frame)).toContainText('Black perspective')
  await snapshot(page, info, 'trainer-queue', 'black-grade-from-unchanged-e4')
  await button(frame, 'Next position').click()
  await expect(path(frame, 'd4')).toBeVisible()
  await button(frame, 'Queue').click()
  await expect(pending(frame).locator('li b')).toHaveText(['c4', 'Nf3', 'e4 / e6', 'e4 / d6'])
  await snapshot(page, info, 'trainer-queue', 'older-siblings-before-grandchildren')
  await button(frame, 'Session').click()
  await count(frame, 'Scored positions', 2)
  await count(frame, 'Scored candidates', 6)
  await count(frame, 'Unscored positions', 0)
  await expect(frame.getByRole('heading', { name: 'Stockfish 18 Lite · 2 s · N=4' })).toBeVisible()
  await expect(frame.getByRole('heading', { name: 'Stockfish 18 Lite · 1 s · N=2' })).toBeVisible()
  await snapshot(page, info, 'trainer-queue', 'split-budget-and-list-size-cohorts')
  await win.getByRole('button', { name: 'Maximize', exact: true }).click()
  await expect(win.getByRole('button', { name: 'Restore', exact: true })).toBeVisible()
  await fixed(frame, ['Cancel'])
  await snapshot(page, info, 'trainer-queue', 'maximized-cohorts', 'maximized')
  await win.getByRole('button', { name: 'Restore', exact: true }).click()
  await expect.poll(async () => (await win.boundingBox())?.width).toBe(1000)
  await fixed(frame, ['Cancel'])
  await snapshot(page, info, 'trainer-queue', 'restored-cohorts')
  const handle = page.locator('.desktop-rnd-window').filter({ has: win }).locator('[style*="cursor: se-resize"]')
  const corner = (await handle.boundingBox())!
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2)
  await page.mouse.down()
  await page.mouse.move(corner.x + corner.width / 2 - 178, corner.y + corner.height / 2 - 166, { steps: 10 })
  await page.mouse.up()
  await expect.poll(async () => (await win.boundingBox())!.width).toBeLessThan(900)
  await fixed(frame, ['Cancel'])
  await snapshot(page, info, 'trainer-queue', 'resized-cohorts', 'manually-resized')

  // Remove every explored child on the next three siblings. No skip or chosen
  // immediate continuation can send a grandchild to the front of the queue.
  for (const [branch, lan, san] of [['d4', 'e7e6', 'e6'], ['c4', 'c7c5', 'c5'], ['Nf3', 'd7d5', 'd5']]) {
    await expect(path(frame, branch)).toBeVisible()
    await pick(frame, lan)
    await button(frame, 'Evaluate').click()
    await expect(scored(frame)).toBeVisible()
    await button(frame, 'Candidates').click()
    await button(frame, `Remove ${san}`).click()
    await button(frame, 'Next position').click()
  }
  await expect(path(frame, 'e4 / e6')).toBeVisible()
  await expect(frame.getByRole('heading', { name: 'White to move' })).toBeVisible()
  const visits = ['position startpos', 'position startpos moves e2e4', 'position startpos moves d2d4', 'position startpos moves c2c4', 'position startpos moves g1f3', 'position startpos moves e2e4 e7e6']
  await expect.poll(async () => (await journal(frame)).flatMap(job => job.sent.filter(message => message.kind === 'start').map(job => job.position))).toEqual(visits)
  expect(net.analyses).toEqual([])
  await button(frame, 'Leave game').click()
  await button(frame, 'Free both sides').click()
  await frame.getByLabel('Analysis engine', { exact: true }).selectOption('builtin-stockfish-18')
  await button(frame, 'Play both sides · free moves').click()
  await expect(frame.locator('.chess-suggestion').first()).toBeVisible({ timeout: 15_000 })
  for (const name of ['d2', 'd4']) await frame.locator(`#analytics-chess-board-square-${name}`).click()
  await expect(frame.getByRole('heading', { name: 'Black to move' })).toBeVisible()
  await expect(frame.locator('.chess-suggestion').first()).toBeVisible({ timeout: 15_000 })
  await snapshot(page, info, 'trainer-queue', 'free-both-sides-keeps-live-hints', 'manually-resized')
  console.log('TRAINER_FIFO', JSON.stringify({ actualWindow: initial, resized: await win.boundingBox(), visits, blackResult: black.search, blackDepth: black.benchmark.depth, offListRank: offList }))
})

test('both shipped Lite engines run privately in XP; real 30 s search remains responsive through Evaluate', async ({ page, context }, info) => {
  test.setTimeout(65_000)
  await observeTrainer(context, true)
  const net = watchChessNetwork(page)
  const frame = await open(page)
  const caps = await frame.locator('html').evaluate(() => ({ frame: crossOriginIsolated, frameSAB: typeof SharedArrayBuffer, top: top?.crossOriginIsolated }))
  expect(caps).toEqual({ frame: false, frameSAB: 'undefined', top: false })
  const assets = {
    'stockfish-18-lite-single.js': '5243fd9b276cab7dfe3ad1d43ab9ead73568fac76468c614242977a210c4a391',
    'stockfish-18-lite-single.wasm': 'a8fbc05ec6920b56d7485826dcb02c5ffd2826bcbf751cf973046f237a9096f1',
    'stockfish-19-lite-single.js': '2ecba87750dc4dbd47085c1975610980f0cedba87ebab2e47a91f43ba5c3404c',
    'stockfish-19-lite-single.wasm': 'ee4f115bdb2d32cadf96cada104a05b5ec257d7ad6f57582190b49bc71f096de',
  }
  for (const [asset, digest] of Object.entries(assets)) {
    const response = await page.request.get(`/vendor/stockfish/${asset}`)
    expect(response.ok()).toBe(true)
    expect(createHash('sha256').update(await response.body()).digest('hex')).toBe(digest)
  }
  let capture = captureWorkerCommands(page)
  await setup(frame, 1)
  const read18 = await capture
  await releaseTrainer(frame)
  await expect(dock(frame)).toContainText('Analysis ready · still blind')
  const uci18 = await read18()
  const supervisorAsset = (await journal(frame))[0].url
  const supervisorHeaders = (await page.request.get(supervisorAsset)).headers()
  expect(supervisorHeaders).toMatchObject({ 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'same-origin' })
  expect(uci18.map(row => row.value)).toEqual(expect.arrayContaining(['id name Stockfish 18 Lite WASM', 'readyok', 'go movetime 1000']))
  expectBlind((await journal(frame))[0])
  await pick(frame, 'g1f3')
  await button(frame, 'Evaluate').click()
  await expect(feedback(frame)).toContainText('Stockfish 18 Lite WASM (stockfish.js 18.0.8)')
  const first = exactResult((await journal(frame))[0], new Chess())
  await button(frame, 'Leave game').click()
  capture = captureWorkerCommands(page)
  await setup(frame, 30, 'stockfish-19-lite')
  const read19 = await capture
  await releaseTrainer(frame)
  await expect(dock(frame)).toContainText('Analyzing in background')
  const uci19 = await read19()
  expect(uci19.map(row => row.value)).toEqual(expect.arrayContaining(['id name Stockfish 19 Lite WASM', 'readyok', 'position startpos', 'go movetime 30000', 'setoption name Threads value 1', 'setoption name Skill Level value 20', 'setoption name MultiPV value 20']))
  expect(uci19.filter(event => event.value.startsWith('go '))).toHaveLength(1)
  await pick(frame, 'd2d4')
  await expect(button(frame, 'Evaluate')).toBeEnabled()
  expectBlind((await journal(frame))[1])
  await snapshot(page, info, 'trainer-search', 'real-30s-blind-search')
  await button(frame, 'Evaluate').focus()
  await page.keyboard.press('Enter')
  await visibleFocus(frame, 'Cancel')
  await expect(dock(frame)).toContainText('Waiting for score')
  await expect(setting(frame, 'Engine')).toBeDisabled()
  await expect(dock(frame).getByRole('progressbar')).not.toHaveAttribute('aria-valuenow')
  await expect(dock(frame).getByRole('timer')).not.toHaveText('0s')
  await fixed(frame, ['Cancel'], false)
  await snapshot(page, info, 'trainer-search', 'real-30s-evaluate-locked')
  await expect(scored(frame)).toBeVisible({ timeout: 38_000 })
  await visibleFocus(frame, 'Next position')
  await verifyOrder(scored(frame), ['d2d4'])
  const timed = exactResult((await journal(frame))[1], new Chess())
  expect(timed.search).toMatchObject({ seconds: 30, engine: 'stockfish-19-lite', build: 'stockfish.js 19.0.2', version: 'Stockfish 19 Lite WASM' })
  // Allow scheduler jitter, not a short substitute or unbounded overrun.
  expect(timed.search.elapsedMs).toBeGreaterThanOrEqual(29_500)
  expect(timed.search.elapsedMs).toBeLessThanOrEqual(33_000)
  expect(net.analyses).toEqual([])
  expect([...net.assets].filter(asset => asset.endsWith('.nnue'))).toEqual([])
  await snapshot(page, info, 'trainer-search', 'real-30s-complete-grade')
  console.log('TRAINER_REAL_ENGINES', JSON.stringify({ caps, assets, supervisorAsset: new URL(supervisorAsset).pathname, requestedAssets: [...net.assets], uci18, uci19UntilEvaluate: uci19, readyBeforeEvaluate: first.search, timed: { ...timed.search, depth: timed.benchmark.depth }, apiAnalysisPosts: net.analyses.length }))
})

test('real nested workers die on replacement, pagehide, leave, reset and XP window close', async ({ page, browser, context }, info) => {
  test.setTimeout(55_000)
  await observeTrainer(context)
  const tracking = await trackEngineWorkers(browser)
  try {
    const frame = await open(page)
    await setup(frame, 30)
    await expect(dock(frame)).toContainText('Analyzing in background')
    await expect.poll(async () => (await tracking.active()).length).toBe(1)
    const first = (await tracking.active())[0]
    await pick(frame, 'e2e4')
    await setting(frame, 'Engine').selectOption('stockfish-19-lite')
    await expect.poll(async () => (await tracking.active()).map(worker => worker.url)).toEqual([expect.stringContaining('stockfish-19-lite-single.js')])
    const second = (await tracking.active())[0]
    expect(second.targetId).not.toBe(first.targetId)
    expect((await journal(frame))[0].stopped).toBe(true)
    await staleMessage(frame, 0, { kind: 'ready' })
    await staleMessage(frame, 0, { kind: 'failed', message: 'Stale failure' })
    await expect(dock(frame)).not.toContainText('Stale failure')
    await verifyOrder(picks(frame), ['e2e4'])
    await button(frame, 'Evaluate').click()
    await expect(dock(frame)).toContainText('Waiting for score')
    const root = new Chess()
    const roots = root.moves({ verbose: true }).map(move => move.lan)
    await staleMessage(frame, 0, { kind: 'result', result: {
      position: 'position startpos', search: { engine: 'stockfish-19-lite', seconds: 30, build: 'stockfish.js 19.0.2', version: 'Stockfish 19 Lite WASM', roots: roots.length, elapsedMs: 30_001 },
      benchmark: { fen: root.fen(), depth: 10, moves: roots.map(uci => ({ uci, score: { kind: 'cp', value: 0 } })) },
    } })
    await expect(scored(frame)).toHaveCount(0)
    await frame.locator('html').evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    })
    await expect(dock(frame).getByRole('alert')).toContainText('Search canceled')
    await expect.poll(async () => (await tracking.active()).length).toBe(0)
    await snapshot(page, info, 'trainer-search', 'pagehide-locked-recovery')
    await button(frame, 'Retry').click()
    await expect(dock(frame)).toContainText('Waiting for score')
    await expect.poll(async () => (await tracking.active()).length).toBe(1)
    expect((await journal(frame))[2].sent).toEqual((await journal(frame))[1].sent)
    await button(frame, 'Leave game').click()
    await expect.poll(async () => (await tracking.active()).length).toBe(0)
    await start(frame)
    await expect(dock(frame)).toContainText('Analyzing in background')
    await expect.poll(async () => (await tracking.active()).length).toBe(1)
    await expect(picks(frame)).toHaveCount(0)
    await button(frame, 'Session').click()
    await count(frame, 'Scored positions', 0)
    await button(frame, 'New game').click()
    await expect.poll(async () => (await tracking.active()).length).toBe(0)
    await start(frame)
    await expect.poll(async () => (await tracking.active()).length).toBe(1)
    await gameWindow(page).getByRole('button', { name: 'Close', exact: true }).click()
    await expect.poll(async () => (await tracking.active()).length).toBe(0)
    console.log('TRAINER_REAL_SHUTDOWN', JSON.stringify({ firstReplaced: first.url, replacement: second.url, childTargetsGone: true, pagehide: 'persisted transition simulated', leaveResetAndClose: true }))
  } finally { await tracking.close() }
})

test('boot, invalid UCI and overrun recover without discarding a draft or letting a stale result score', async ({ page, context }, info) => {
  test.setTimeout(45_000)
  await observeTrainer(context)
  let mode: 'boot-error' | 'silent' | 'boot-only' | 'invalid' | 'score' = 'boot-error'
  const fixtures = await controlEngine(context, () => mode, [[], ['e4']])
  await page.clock.install()
  const frame = await open(page)
  await setup(frame, 1)
  await expect(dock(frame).getByRole('alert')).toContainText('could not start')
  expect((await journal(frame))[0]).toMatchObject({ received: [{ kind: 'failed', message: expect.stringContaining('could not start') }], stopped: true })
  await expect(button(frame, 'Evaluate')).toBeDisabled()
  await fixed(frame, ['Retry'])
  mode = 'silent'
  await button(frame, 'Retry').click()
  await expect.poll(async () => (await journal(frame)).length).toBe(2)
  await expect(dock(frame)).toContainText('Loading engine')
  await page.clock.fastForward(20_001)
  await expect(dock(frame).getByRole('alert')).toContainText('could not start')
  expect((await journal(frame))[1].stopped).toBe(true)
  mode = 'invalid'
  await button(frame, 'Retry').click()
  await expect(dock(frame).getByRole('alert')).toContainText('No complete ranking')
  await pick(frame, 'e2e4')
  await pick(frame, 'd2d4')
  await button(frame, 'Evaluate').click() // failure already known when the draft locks
  await expect(feedback(frame)).toContainText('Retry the locked ranking')
  await expect(scored(frame)).toHaveCount(0)
  await fixed(frame, ['Retry', 'Continue unscored'])
  mode = 'boot-only'
  await button(frame, 'Retry').click()
  await expect(dock(frame)).toContainText('Waiting for score')
  await page.clock.fastForward(4_001)
  await expect(dock(frame).getByRole('alert')).toContainText('time limit')
  expect((await journal(frame))[3].stopped).toBe(true)
  await snapshot(page, info, 'trainer-search', 'bounded-locked-overrun')
  mode = 'score'
  await setting(frame, 'Budget').selectOption('2')
  await expect(dock(frame)).toContainText('Analysis ready · still blind')
  await verifyOrder(picks(frame), ['e2e4', 'd2d4'])
  await button(frame, 'Evaluate').click()
  await verifyOrder(scored(frame), ['e2e4', 'd2d4'])
  const real = exactResult((await journal(frame))[4], new Chess()) // complete fixture via the real UCI supervisor
  expect(real.benchmark.depth).toBe(8)
  await button(frame, 'Next position').click()
  await expect(path(frame, 'e4')).toBeVisible()
  await expect(dock(frame)).toContainText('Analysis ready · still blind')
  await staleMessage(frame, 3, { kind: 'result', result: real })
  await button(frame, 'Queue').click()
  await expect(pending(frame).locator('li b')).toHaveText(['d4'])
  await snapshot(page, info, 'trainer-search', 'reconfigured-fresh-grade-and-preserved-fifo')
  expect(fixtures).toEqual(['boot-error', 'silent', 'invalid', 'boot-only', 'score', 'score'])
  console.log('TRAINER_FAILURES', JSON.stringify({ fixtures, bootTimeoutMs: 20_000, overrunMs: 4000, generations: (await journal(frame)).map(job => ({ sent: job.sent.map(command => command.kind), received: job.received.map(event => event.kind), terminated: job.stopped })) }))
})

test('N=1 forced move, mate, empty queue and four noncommitting promotions in XP', async ({ page, context }, info) => {
  test.setTimeout(85_000)
  await observeTrainer(context)
  const line = ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'd6', 'Nc3', 'Bg4', 'Nxe5', 'Bxd1', 'Bxf7+', 'Ke7', 'Nd5#']
  const underpromotion = ['a4', 'h5', 'a5', 'h4', 'a6', 'h3', 'axb7', 'hxg2']
  const children = [...line.map((_, index) => line.slice(0, index + 1)), ...underpromotion.map((_, index) => underpromotion.slice(0, index + 1)), [...underpromotion, 'bxa8=N']]
  const fixtures = await controlEngine(context, () => 'score', [[], ...children])
  const frame = await open(page)
  await setup(frame, 1)
  await button(frame, 'Session').click()
  await expect(frame.getByRole('table', { name: 'Cumulative hit rates' }).getByLabel('No scored samples')).toHaveCount(30)
  const chess = new Chess()
  for (const san of line.slice(0, 11)) await playQueued(frame, chess.move(san).lan)
  expect(chess.moves()).toEqual(['Ke7'])
  await pick(frame, 'e8e7')
  await verifyOrder(picks(frame), ['e8e7'])
  await snapshot(page, info, 'trainer-edges', 'one-forced-reply-ranked-blind')
  await button(frame, 'Evaluate').click()
  await expect(feedback(frame)).toContainText('Recall 1/1 · Engine #1 first')
  const forced = exactResult((await journal(frame)).at(-1)!, chess)
  expect(forced.search.roots).toBe(1)
  expect(forced.benchmark.depth).toBe(8)
  await button(frame, 'Next position').click()
  await playQueued(frame, 'c3d5')
  await expect(frame.getByRole('heading', { name: 'White wins by checkmate' })).toBeVisible()
  await expect(dock(frame)).toContainText('Terminal branch · no search')
  const jobs = (await journal(frame)).length
  expect(jobs).toBe(line.length)
  await button(frame, 'Next position').dblclick()
  await expect(dock(frame)).toContainText('Queue complete')
  await expect(frame.getByRole('heading', { name: 'White wins by checkmate' })).toBeVisible()
  await expect(button(frame, 'Next position')).toBeDisabled()
  expect(await journal(frame)).toHaveLength(jobs)
  await button(frame, 'Session').click()
  await count(frame, 'Scored positions', line.length)
  await snapshot(page, info, 'trainer-edges', 'checkmate-and-queue-complete')
  await button(frame, 'Leave game').click()
  await start(frame)
  const promote = new Chess()
  for (const san of underpromotion) await playQueued(frame, promote.move(san).lan)
  await pick(frame, 'b7a8n')
  await pick(frame, 'b7a8q')
  await pick(frame, 'b7a8r')
  await pick(frame, 'b7a8b')
  await verifyOrder(picks(frame), ['b7a8n', 'b7a8q', 'b7a8r', 'b7a8b'])
  await expect(frame.getByRole('dialog', { name: 'Promote pawn' })).toHaveCount(0)
  await expect(board(frame)).toHaveAttribute('data-fen', promote.fen())
  await expect(square(frame, 'b7').locator('[data-piece="wP"]')).toHaveCount(1)
  await snapshot(page, info, 'trainer-edges', 'four-distinct-promotion-picks')
  await button(frame, 'Evaluate').click()
  await expect(scored(frame)).toBeVisible()
  await button(frame, 'Next position').click()
  await expect(square(frame, 'a8').locator('[data-piece="wN"]')).toHaveCount(1)
  await expect(board(frame)).toHaveAttribute('data-fen', promote.move('bxa8=N').after)
  await button(frame, 'Queue').click()
  await expect(pending(frame).locator('li')).toHaveCount(3)
  await expect(dock(frame)).toContainText('Analysis ready · still blind')
  expect(fixtures).toEqual(Array(jobs + underpromotion.length + 2).fill('score'))
  await snapshot(page, info, 'trainer-edges', 'underpromotion-opens-and-retains-siblings')
  console.log('TRAINER_EDGE_UI', JSON.stringify({ forcedRoots: forced.search.roots, mateRequests: 0, terminalReplay: line, underpromotionReplay: promote.history(), alternatePromotionsQueued: 3 }))
})

test('compact keyboard actions pass visible focus to recovery without stealing it on failure', async ({ page, context }, info) => {
  await controlEngine(context, () => 'boot-only')
  await page.clock.install()
  await page.emulateMedia({ forcedColors: 'active' })
  const frame = await open(page, { width: 320, height: 640 })
  await setup(frame, 30)
  await expect(dock(frame)).toContainText('Analyzing in background')
  await square(frame, 'e2').focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Space')
  await verifyOrder(picks(frame), ['e2e4'])
  const evaluate = button(frame, 'Evaluate')
  for (let tab = 0; tab < 16 && !await evaluate.evaluate(node => node === node.ownerDocument.activeElement); tab++) {
    await page.keyboard.press('Tab')
  }
  await visibleFocus(frame, 'Evaluate')
  await page.keyboard.down('Enter')
  await visibleFocus(frame, 'Cancel')
  await page.keyboard.down('Enter') // Still holding Evaluate must not activate Cancel.
  await page.keyboard.up('Enter')
  await expect(dock(frame)).toContainText('Waiting for score')
  await visibleFocus(frame, 'Cancel')
  await snapshot(page, info, 'trainer-compact', 'keyboard-evaluate-focuses-cancel', '320x640')
  await page.keyboard.press('Space')
  await visibleFocus(frame, 'Retry')
  await expect(dock(frame).getByRole('alert')).toContainText('Search canceled')
  await snapshot(page, info, 'trainer-compact', 'keyboard-cancel-focuses-retry', '320x640')
  await page.keyboard.press('Enter')
  await visibleFocus(frame, 'Cancel')
  await expect(dock(frame)).toContainText('Waiting for score')
  await button(frame, 'Queue').press('Enter')
  await page.clock.fastForward(33_001)
  await expect(dock(frame).getByRole('alert')).toContainText('Search exceeded its time limit')
  await visibleFocus(frame, 'Queue')
  await snapshot(page, info, 'trainer-compact', 'worker-failure-keeps-focus-on-queue', '320x640')
})

for (const [scenario, size] of [['trainer-narrow', { width: 390, height: 844 }], ['trainer-compact', { width: 320, height: 640 }]] as const) {
  test.describe(scenario, () => {
    test.use({ hasTouch: true })
    test('board focus, 10 picks and fixed controls survive a scrolled recovery', async ({ page, context }, info) => {
      test.setTimeout(55_000)
      await observeTrainer(context)
      let allRoots = false
      const fixtures = await controlEngine(context, () => allRoots ? 'score' : 'boot-only', [[], ['e4']])
      await page.addInitScript(() => localStorage.setItem('analytics-games.material.v1', 'solid'))
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const frame = await open(page, size)
      const state = `${size.width}x${size.height}`
      await setup(frame, 30)
      await expect(frame.locator('html')).toHaveAttribute('data-ui-material', 'solid')
      await expect(dock(frame)).toHaveCSS('backdrop-filter', 'none')
      await expectActionReady(square(frame, 'e2'))
      await square(frame, 'e2').focus()
      await page.keyboard.press('Enter')
      await page.keyboard.press('ArrowUp')
      await page.keyboard.press('ArrowUp')
      await page.keyboard.press('Space')
      await expect(square(frame, 'e4')).toBeFocused()
      expect(await square(frame, 'e4').evaluate(node => node.matches(':focus-visible'))).toBe(true)
      await verifyOrder(picks(frame), ['e2e4'])
      await snapshot(page, info, scenario, 'keyboard-square-focus-after-ranking', state)
      for (const lan of TEN.slice(1)) await pick(frame, lan, true)
      await pick(frame, 'h2h3', true)
      await verifyOrder(picks(frame), TEN)
      await expect(board(frame)).toHaveAttribute('data-fen', new Chess().fen())
      await expect(picks(frame).locator('li').first()).toHaveCSS('background-color', /^rgb\(/)
      const scroll = async () => {
        expect(await details(frame).evaluate(node => { node.scrollTop = node.scrollHeight; return node.scrollTop })).toBeGreaterThan(10)
      }
      await scroll()
      const sizes = await fixed(frame, ['Evaluate', 'Cancel'])
      await snapshot(page, info, scenario, 'ten-blind-picks-scrolled-fixed-actions', state)
      const evaluate = (await button(frame, 'Evaluate').boundingBox())!
      const tapEvaluate = () => page.touchscreen.tap(evaluate.x + evaluate.width / 2, evaluate.y + evaluate.height / 2)
      await tapEvaluate()
      await expect(dock(frame)).toContainText('Waiting for score')
      // When the lock removes Evaluate, its old hit area must not become Leave.
      await tapEvaluate()
      await expect(dock(frame)).toContainText('Waiting for score')
      await expect(dock(frame).getByRole('timer')).not.toHaveText('0s')
      await expect(dock(frame).getByRole('progressbar')).not.toHaveAttribute('aria-valuenow')
      await button(frame, 'Candidates').click()
      await scroll()
      await fixed(frame, ['Cancel'], false)
      await snapshot(page, info, scenario, 'locked-ranking-clock-with-details-scrolled', state)
      await repeatCancel(page, frame, 'mouse')
      await verifyOrder(picks(frame), TEN)
      await button(frame, 'Session').click()
      await count(frame, 'Scored positions', 0)
      await count(frame, 'Unscored positions', 0)
      await snapshot(page, info, scenario, 'repeat-mouse-cancel-keeps-zero-records', state)
      await button(frame, 'Candidates').click()
      await scroll()
      await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' })
      const a = await square(frame, 'a8').evaluate(node => getComputedStyle(node).backgroundColor)
      const b = await square(frame, 'b8').evaluate(node => getComputedStyle(node).backgroundColor)
      expect(a).not.toBe(b)
      await snapshot(page, info, scenario, 'locked-error-and-recovery-in-forced-colors', state)
      await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'reduce' })
      await button(frame, 'Retry').tap()
      await expect(dock(frame)).toContainText('Waiting for score')
      await repeatCancel(page, frame, 'touch')
      await verifyOrder(picks(frame), TEN)
      await button(frame, 'Session').click()
      await count(frame, 'Unscored positions', 0)
      await expect(path(frame, 'Start position')).toBeVisible()
      await snapshot(page, info, scenario, 'repeat-touch-cancel-keeps-zero-records', state)
      await button(frame, 'Continue unscored').tap()
      await verifyOrder(picks(frame), TEN)
      await expect(path(frame, 'Start position')).toBeVisible()
      await scroll()
      await fixed(frame, ['Next position'])
      await button(frame, 'Session').click()
      await count(frame, 'Unscored positions', 1)
      await snapshot(page, info, scenario, 'explicit-skip-records-one-without-advancing', state)
      allRoots = true
      await button(frame, 'Next position').click()
      await expect(path(frame, 'e4')).toBeVisible()
      await expect(dock(frame)).toContainText('Analysis ready · still blind')
      expect(fixtures).toEqual(['boot-only', 'boot-only', 'score'])
      await button(frame, 'Queue').click()
      await expect(pending(frame).locator('li b')).toHaveText(['d4', 'c4', 'Nf3', 'a4', 'b4', 'f4', 'g4', 'h4', 'Nc3'])
      await scroll()
      await fixed(frame, ['Cancel'])
      await snapshot(page, info, scenario, 'next-position-and-nine-queued-with-controls-fixed', state)
      await button(frame, 'Session').click()
      await count(frame, 'Scored positions', 0)
      await count(frame, 'Unscored positions', 1)
      // Repeat the gesture on a child with an existing pending queue and record.
      allRoots = false
      await setting(frame, 'Budget').selectOption('29')
      await expect(dock(frame)).toContainText('Analyzing in background')
      await pick(frame, 'e7e6', true)
      await button(frame, 'Evaluate').tap()
      await expect(dock(frame)).toContainText('Waiting for score')
      await repeatCancel(page, frame, 'touch')
      await button(frame, 'Candidates').click()
      await verifyOrder(picks(frame), ['e7e6'])
      await button(frame, 'Queue').click()
      await expect(path(frame, 'e4')).toBeVisible()
      await expect(pending(frame).locator('li b')).toHaveText(['d4', 'c4', 'Nf3', 'a4', 'b4', 'f4', 'g4', 'h4', 'Nc3'])
      await snapshot(page, info, scenario, 'repeat-touch-cancel-retains-child-and-siblings', state)
      await button(frame, 'Session').click()
      await count(frame, 'Scored positions', 0)
      await count(frame, 'Scored candidates', 0)
      await count(frame, 'Unscored positions', 1)
      expect(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth && document.documentElement.scrollHeight === innerHeight)).toBe(true)
      console.log('TRAINER_COMPACT_DOCK', JSON.stringify({ scenario, size, ...sizes, exactFocus: 'e4', N: 10, pending: 9, repeatCancel: ['mouse', 'touch'], childAndMetricsPreserved: true, phases: ['blind', 'locked', 'error', 'next'], noDocumentOverflow: true }))
    })
  })
}
