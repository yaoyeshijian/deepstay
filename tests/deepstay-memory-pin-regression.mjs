import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { fileURLToPath } from 'node:url'

const root = new URL('../src/', import.meta.url)
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.startsWith(root.href)) {
      const file = new URL(specifier.slice(0, -3) + '.ts', context.parentURL)
      if (existsSync(fileURLToPath(file))) return { url: file.href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.startsWith(root.href) && url.endsWith('.ts')) {
      return {
        format: 'module',
        source: stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' }),
        shortCircuit: true,
      }
    }
    return nextLoad(url, context)
  },
})
await import('fake-indexeddb/auto')
const saved = new Map()
globalThis.localStorage = {
  getItem: (key) => saved.get(key) ?? null,
  setItem: (key, value) => saved.set(key, value),
  removeItem: (key) => saved.delete(key),
}
globalThis.window = new EventTarget()
globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })
globalThis.__API_ORIGIN__ = 'https://api.deepseek.com'
globalThis.requestAnimationFrame = (callback) => setTimeout(callback, 0)
globalThis.cancelAnimationFrame = clearTimeout

const settings = await import(new URL('services/settings.ts', root))
const db = await import(new URL('services/chat/db.ts', root))
const store = await import(new URL('services/chat/store.ts', root))
const drafts = await import(new URL('services/chat/drafts.ts', root))
const { prepareContextMemory } = await import(new URL('services/chat/contextMemory.ts', root))
const { parseMemoryExtraction } = await import(new URL('services/chat/memoryRecords.ts', root))
const {
  loadEffectiveSessionMemory,
  updateSessionMemoryRecordText,
  setSessionMemoryRecordsPinned,
} = await import(new URL('services/chat/memoryControl.ts', root))

assert.equal(settings.useSettings.getState().autoPinMemory, true, 'AI auto-pin defaults on')
assert.equal(settings.useSettings.getState().memoryPinApproval, false, 'Pin approval defaults off (non-blocking)')

const sse = (text) => new Response(
  `data: ${JSON.stringify({ id: 'm1', model: 'fixture', choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: 'm1', model: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
  { headers: { 'content-type': 'text/event-stream' } }
)

// 1. Parser contract: pin accepted only as strict boolean true on non-correction kinds.
const unitSlices = [{
  message: { id: 'um1', role: 'user', content: '铁律：主线女主名字永远是林霜。', createdAt: 1, files: [] },
  fingerprint: 'fp1', start: 0, end: 15,
}]
const parsedPin = parseMemoryExtraction(JSON.stringify({
  summary: '设定确立',
  records: [
    { kind: 'setting', actor: 'user', realm: 'roleplay', key: '女主本名', text: '主线女主名字永远是林霜', sources: [{ messageId: 'um1', quote: '铁律：主线女主名字永远是林霜' }], pin: true },
    { kind: 'preference', actor: 'user', realm: 'roleplay', key: '喝茶', text: '喜欢喝茶', sources: [{ messageId: 'um1', quote: '名字' }], pin: 'yes' },
  ],
}), { sessionId: 's-unit', segmentId: 'seg1', sources: unitSlices, knownRecords: [], sourceOrder: new Map([['um1', 0]]) })
assert.equal(parsedPin.records[0].pinned, true)
assert.equal(parsedPin.records[1].pinned, undefined, 'non-boolean pin is ignored')

// 2. prepareContextMemory mode='auto': AI pin policy + pending approval mode + autoPin off switch.
settings.setApiConnection({
  apiKey: 'pin-key', apiBaseUrl: 'https://pin.example.test/v1', apiProtocol: 'openai', model: 'fixture', models: ['fixture'],
})
const longHistory = Array.from({ length: 10 }, (_, i) => [
  { id: `au-${i}`, role: 'user', content: `第${i}条铁律设定：林霜是北境剑主，银月纹章不可遗失。${'设定铺垫细节。'.repeat(40)}`, files: [], createdAt: 1_700_000_000_000 + i * 20_000 },
  { id: `aa-${i}`, role: 'assistant', model: 'fixture', status: 'done', stopReason: 'end_turn', blocks: [{ type: 'text', text: `回应第${i}段。${'剧情继续推进。'.repeat(40)}` }], createdAt: 1_700_000_000_005 + i * 20_000 },
]).flat()

let fetchMode = 'pinTrue'
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(init.body)
  if (JSON.stringify(body).includes('你只负责整理已有聊天记录')) {
    const m = /\[user · [^\]]+ · ([^\]]+)\]\n([^\n]{16})/.exec(body.messages.at(-1).content)
    const records = m ? [{
      kind: 'setting', actor: 'user', realm: 'roleplay', key: '林霜身份',
      text: fetchMode === 'pinTrue' ? '林霜是北境剑主且名字永不变' : '普通背景记录',
      sources: [{ messageId: m[1], quote: m[2] }],
      pin: fetchMode === 'pinTrue',
    }] : []
    return sse(JSON.stringify({ summary: '北境剑主线设定脉络。', records }))
  }
  return sse('继续。')
}

const runAutoPrepare = async (opts) => {
  const committed = []
  const result = await prepareContextMemory({
    mode: 'auto',
    sessionId: 's-auto',
    history: longHistory,
    question: { id: 'q', role: 'user', content: '接着写林霜的故事。', files: [], createdAt: Date.now() },
    snapshot: { records: [], segments: [] },
    apiKey: 'pin-key',
    connection: { baseUrl: 'https://pin.example.test/v1', protocol: 'openai' },
    model: 'fixture',
    signal: new AbortController().signal,
    inputBudget: 4_500,
    ...opts,
    onCommit: async (update) => { committed.push(...update.records); return true },
  })
  return { result, committed }
}

const autoDirect = await runAutoPrepare({ autoPinMemory: true, pinApprovalRequired: false })
assert.ok(autoDirect.committed.some((r) => r.pinned === true && !r.pinPending), 'auto mode pins immediately when approval off')
assert.ok((autoDirect.result.dynamicMemory ?? '').includes('长期固定核心记忆') && autoDirect.result.dynamicMemory.includes('林霜是北境剑主且名字永不变'))
const firstPinnedCount = (autoDirect.result.dynamicMemory.match(/林霜是北境剑主且名字永不变/g) ?? []).length
assert.equal(firstPinnedCount, 1, 'pinned item appears only once (excluded from regular core budget)')

const autoPending = await runAutoPrepare({ autoPinMemory: true, pinApprovalRequired: true })
assert.ok(autoPending.committed.some((r) => r.pinned === true && r.pinPending === true), 'approval mode marks AI pins as pinPending')
assert.ok(!autoPending.result.dynamicMemory.includes('长期固定核心记忆'), 'pending pin is NOT injected into pinned section before approval')

fetchMode = 'plain'
const autoDisabled = await runAutoPrepare({ autoPinMemory: false, pinApprovalRequired: false })
assert.ok(autoDisabled.committed.every((r) => !r.pinned), 'autoPinMemory=false never auto-pins new records')
fetchMode = 'pinTrue'
const autoOptOut = await runAutoPrepare({ autoPinMemory: false, pinApprovalRequired: false })
assert.ok(autoOptOut.committed.every((r) => !r.pinned), 'autoPinMemory=false strips model pin=true requests')

// 3. Real store + DB flow: manual compact -> pin/unpin/approve/reject -> outbound request verification.
settings.setContextMemoryEnabled(true)
settings.setGeneration({ contextTokens: 24_000 })
settings.setReplayMemorySnapshots(false)
await store.initChat()
const id = 'pin-store-main'
const history = longHistory.slice(0, 16).map((m, i) => ({ ...m, id: `st-${m.role}-${i}` }))
await db.saveSession({ id, title: 'pin-test', createdAt: 1, updatedAt: 2, messages: history })
store.useChatStore.setState((state) => ({ sessions: [...state.sessions.filter((s) => s.id !== id), { id, title: 'pin-test', createdAt: 1, updatedAt: 2 }] }))
store.selectSession(id)
const wait = async (predicate) => {
  const deadline = Date.now() + 10_000
  while (!await predicate()) {
    if (Date.now() > deadline) throw new Error('pin test timeout')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
await wait(() => store.useChatStore.getState().sessionCache[id])

assert.equal(await store.compactSession(id), 'saved')
let view = await loadEffectiveSessionMemory(id)
const autoPinned = view.records.find((r) => r.pinned)
assert.ok(autoPinned, 'manual compaction saved AI-pinned record')
const normalRecord = view.records.find((r) => !r.pinned) ?? {
  ...autoPinned, id: `${autoPinned.id}-normal`, pinned: undefined,
}
if (!view.records.some((r) => r.id === normalRecord.id)) {
  await db.editMemoryRecords(id, [normalRecord], [])
}

// Simulate a pending pin request stored in DB (as if approval mode had produced it).
const pendingRecord = { ...autoPinned, id: `${autoPinned.id}-pending`, text: '特殊待批规则XYZ', pinned: true, pinPending: true }
await db.editMemoryRecords(id, [pendingRecord], [])

// Before approval: pending item may appear in normal core/recall, but must NOT be in the pinned section.
let chatBodies = []
const realFetch = globalThis.fetch
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body)
  if (!JSON.stringify(body).includes('你只负责整理已有聊天记录')) chatBodies.push(body)
  return realFetch(url, init)
}
drafts.setDraftText(id, '写下一幕。')
assert.equal(store.sendMessage(id), true)
await wait(() => !store.useChatStore.getState().streaming[id])
let ctxText = chatBodies.at(-1).messages.filter((m) => typeof m.content === 'string').map((m) => m.content).join('\n')
assert.ok(ctxText.includes(autoPinned.text), 'auto-pinned item is injected')
drafts.setDraftText(id, '再写一幕。')
assert.equal(store.sendMessage(id), true)
await wait(() => !store.useChatStore.getState().streaming[id])
ctxText = chatBodies.at(-1).messages.filter((m) => typeof m.content === 'string').map((m) => m.content).join('\n')
// Pending item can still be recalled or included in normal core, so verify pinned section does not carry it.
const pinnedSection = ctxText.match(/\[长期固定核心记忆[^\]]*\]\n([\s\S]*?)(?=\n\n|$)/)?.[1] ?? ''
assert.ok(!pinnedSection.includes('特殊待批规则XYZ'), 'pending item is excluded from pinned section specifically')
assert.ok(ctxText.includes('特殊待批规则XYZ'), 'pending item still participates as a normal memory before approval')

// Approve pending pin -> enters pinned section on next turn.
assert.equal(await setSessionMemoryRecordsPinned(id, [pendingRecord.id], 'pin'), true)
view = await loadEffectiveSessionMemory(id)
assert.ok(view.records.some((r) => r.id === pendingRecord.id && r.pinned && !r.pinPending), 'approve clears pinPending and keeps pinned')
drafts.setDraftText(id, '继续第三幕。')
assert.equal(store.sendMessage(id), true)
await wait(() => !store.useChatStore.getState().streaming[id])
ctxText = chatBodies.at(-1).messages.filter((m) => typeof m.content === 'string').map((m) => m.content).join('\n')
assert.ok((ctxText.match(/\[长期固定核心记忆[^\]]*\]\n([\s\S]*?)(?=\n\n|$)/)?.[1] ?? '').includes('特殊待批规则XYZ'), 'approved item now sent in pinned section')

// Reject/unpin a pin suggestion -> record survives as normal memory (not deleted).
assert.equal(await setSessionMemoryRecordsPinned(id, [pendingRecord.id], 'unpin'), true)
view = await loadEffectiveSessionMemory(id)
assert.ok(view.records.some((r) => r.id === pendingRecord.id && !r.pinned && !r.pinPending), 'unpin keeps record and clears flags')

// Cross-session pin attempt is ignored.
await setSessionMemoryRecordsPinned('other-session', [pendingRecord.id], 'pin')
view = await loadEffectiveSessionMemory(id)
assert.ok(view.records.some((r) => r.id === pendingRecord.id && !r.pinned), 'cross-session pin rejected')

// 4. Per-chat retention profile: stored on session.contextMemory.retention, persisted, isolated between chats.
const otherId = 'pin-store-other'
await db.saveSession({ id: otherId, title: 'other', createdAt: 1, updatedAt: 2, messages: [] })
assert.equal(store.useChatStore.getState().sessionCache[id].contextMemory?.retention, undefined)
store.setSessionContextMemoryRetention(id, 'fidelity')
assert.equal(store.useChatStore.getState().sessionCache[id].contextMemory?.retention, 'fidelity')
await wait(async () => (await db.loadSession(id))?.contextMemory?.retention === 'fidelity')
assert.notEqual((await db.loadSession(otherId))?.contextMemory?.retention, 'fidelity', 'other chat keeps its own retention')
store.setSessionContextMemoryRetention(id, 'economy')
await wait(async () => (await db.loadSession(id))?.contextMemory?.retention === 'economy')
assert.ok((await db.loadSession(id))?.contextMemory?.fixed === '', 'existing fixed field preserved when switching retention')

console.log('deepstay-memory-pin-regression: OK')
