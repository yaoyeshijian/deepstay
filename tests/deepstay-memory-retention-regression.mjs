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

const saved = new Map()
globalThis.localStorage = {
  getItem: (key) => saved.get(key) ?? null,
  setItem: (key, value) => saved.set(key, value),
  removeItem: (key) => saved.delete(key),
}
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })
globalThis.__API_ORIGIN__ = 'https://api.deepseek.com'

const { previewContextMemory, CONTEXT_MEMORY_RETENTION_PROFILES, estimateContextTokens } =
  await import(new URL('services/chat/contextMemory.ts', root))
const { MEMORY_VERSION } = await import(new URL('services/chat/memoryRecords.ts', root))

assert.deepEqual(CONTEXT_MEMORY_RETENTION_PROFILES.balanced, {
  coreBudget: 1_500, recallBudget: 3_000, recallWindows: 6, summaryBudget: 2_000,
}, 'Balanced profile must preserve the exact historical budget constants')
// Retention is stored per chat on session.contextMemory.retention, not in global settings (covered in store suite).

// Build a long compacted branch: 14 summaries, 40 records, and many keyword-rich older messages.
const history = []
const now = Date.now() - 100_000_000
const makeUser = (id, text, index) => ({ id, role: 'user', content: text, files: [], createdAt: now + index * 2_000 })
const makeReply = (id, text, userId, index) => ({
  id, role: 'assistant', userMessageId: userId, createdAt: now + index * 2_000 + 1_000,
  status: 'done', stopReason: 'stop', model: 'qa-model', thinking: false,
  blocks: [{ type: 'text', text }], accumulatedTokenUsage: 0,
})
const sourcesFor = (msg) => [{ messageId: msg.id, fingerprint: 'fp', start: 0, end: msg.content.length }]
for (let i = 0; i < 14; i += 1) {
  history.push(makeUser(`u${i}`, `第${i}章线索：银月徽章与北境盟约的秘密第${i}段。`, i))
  history.push(makeReply(`a${i}`, `角色回应了银月徽章的来历，并补充北境盟约细节，涉及暗语「风铃草计划」与坐标「霜港灯塔」。`.repeat(8), `u${i}`, i))
}
const recentFrom = 12
const recentTurns = history.slice(recentFrom * 2)
const snapshotSegments = []
for (let i = 0; i < 14; i += 1) {
  snapshotSegments.push({
    id: `seg${i}`, sessionId: 's1', sources: sourcesFor(history[i * 2]),
    summary: `第${i}章剧情脉络：银月徽章与北境盟约的推进过程，角色之间围绕霜港灯塔的信任与试探逐步加深。`.repeat(5),
    provider: 'deepseek', model: 'qa-model', createdAt: now + i * 2_000, extractorVersion: MEMORY_VERSION,
    checkpoint: { retainedFromId: recentTurns[0].id, lastReplyId: recentTurns.at(-1).id, complete: true },
  })
}
const snapshotRecords = []
for (let i = 0; i < 40; i += 1) {
  const msg = history[(i % 14) * 2]
  snapshotRecords.push({
    id: `rec${i}`, sessionId: 's1',
    kind: i % 4 === 0 ? 'setting' : i % 4 === 1 ? 'event' : i % 4 === 2 ? 'preference' : 'promise',
    actor: 'user', realm: 'roleplay', key: `关键伏笔标记${String(i).padStart(2, '0')}`,
    text: `伏笔记录内容${String(i).padStart(2, '0')}：关于霜港灯塔下埋藏的银月徽章与北境盟约的详细补充说明。`.repeat(3),
    sources: sourcesFor(msg), supersedes: [], extractedAt: now + i * 1_000, extractorVersion: MEMORY_VERSION,
  })
}

const renderFor = (retention) => previewContextMemory({
  sessionId: 's1',
  history,
  question: { id: 'q', role: 'user', content: '银月徽章、北境盟约、风铃草计划、霜港灯塔接下来怎样？', files: [], createdAt: Date.now() },
  snapshot: { records: snapshotRecords, segments: snapshotSegments },
  connection: { baseUrl: 'https://qa.example.test/v1', protocol: 'openai' },
  model: 'qa-model',
  signal: new AbortController().signal,
  inputBudget: 120_000,
  retention,
}).then((ctx) => {
  assert.equal(ctx.active, true)
  const text = ctx.dynamicMemory ?? ''
  const summaryCount = (text.match(/\[来源消息时间/g) ?? []).length
  const recalledCount = (text.match(/\[当前会话相关原文/g) ?? []).length
  const recordHits = snapshotRecords.filter((r) => text.includes(r.text)).length
  return { text, summaryCount, recalledCount, recordHits, tokens: estimateContextTokens(text) }
})

const economy = await renderFor('economy')
const defaultImplicit = await previewContextMemory({
  sessionId: 's1', history,
  question: { id: 'q', role: 'user', content: '银月徽章、北境盟约、风铃草计划、霜港灯塔接下来怎样？', files: [], createdAt: Date.now() },
  snapshot: { records: snapshotRecords, segments: snapshotSegments },
  connection: { baseUrl: 'https://qa.example.test/v1', protocol: 'openai' },
  model: 'qa-model', signal: new AbortController().signal, inputBudget: 120_000,
})
const balanced = await renderFor('balanced')
const fidelity = await renderFor('fidelity')

assert.equal(defaultImplicit.dynamicMemory, balanced.text, 'Omitting retention is byte-identical to balanced')
assert.ok(balanced.summaryCount >= 3 && balanced.summaryCount <= 6, `Balanced keeps ~4 summaries, got ${balanced.summaryCount}`)
assert.ok(economy.summaryCount < balanced.summaryCount, `Economy has fewer summaries (${economy.summaryCount} < ${balanced.summaryCount})`)
assert.ok(fidelity.summaryCount > balanced.summaryCount * 1.8, `Fidelity retains far more summaries (${fidelity.summaryCount} vs ${balanced.summaryCount})`)
assert.ok(economy.recordHits < balanced.recordHits, `Economy keeps fewer core records (${economy.recordHits} < ${balanced.recordHits})`)
assert.ok(fidelity.recordHits > balanced.recordHits, `Fidelity keeps more core records (${fidelity.recordHits} > ${balanced.recordHits})`)
assert.ok(balanced.tokens <= 3_000 * 4 + 3_000, 'Balanced stays bounded by historical memory budgets')
assert.ok(fidelity.tokens > balanced.tokens * 1.4, `Fidelity injects substantially more saved context (${fidelity.tokens} vs ${balanced.tokens})`)

console.log('deepstay-memory-retention-regression: OK', {
  summaries: [economy.summaryCount, balanced.summaryCount, fidelity.summaryCount],
  coreRecords: [economy.recordHits, balanced.recordHits, fidelity.recordHits],
  tokens: [economy.tokens, balanced.tokens, fidelity.tokens],
})
