import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { fileURLToPath } from 'node:url'

const sourceRoot = new URL('../src/', import.meta.url)
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.startsWith(sourceRoot.href)) {
      const candidate = new URL(specifier.slice(0, -3) + '.ts', context.parentURL)
      if (existsSync(fileURLToPath(candidate))) return { url: candidate.href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.startsWith(sourceRoot.href) && url.endsWith('.ts')) {
      return {
        format: 'module',
        source: stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' }),
        shortCircuit: true,
      }
    }
    return nextLoad(url, context)
  },
})
await import(new URL('../node_modules/fake-indexeddb/auto/index.mjs', import.meta.url))
const saved = new Map()
globalThis.localStorage = {
  getItem: key => saved.get(key) ?? null,
  setItem: (key, value) => saved.set(key, String(value)),
  removeItem: key => saved.delete(key),
}
globalThis.window = new EventTarget()
globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })
globalThis.__API_ORIGIN__ = 'https://api.deepseek.com'
globalThis.requestAnimationFrame = callback => setTimeout(() => callback(Date.now()), 0)
globalThis.cancelAnimationFrame = token => clearTimeout(token)

const settings = await import(new URL('services/settings.ts', sourceRoot))
const store = await import(new URL('services/chat/store.ts', sourceRoot))
const drafts = await import(new URL('services/chat/drafts.ts', sourceRoot))
const { ApiError, fetchCompatibleModelReasoningLevels } = await import(new URL('services/api/client.ts', sourceRoot))
const { getReasoningEffortRejection, planReasoningEffortFallback } = await import(new URL('services/api/reasoningEffort.ts', sourceRoot))

const checks = []

// ---------- 1. 纯报错解析与就近档位规划 ----------
const http400 = (message, code) => new ApiError('http', message, 400, code)

const openaiMax = getReasoningEffortRejection(http400(
  "Unsupported value: 'reasoning_effort' does not support 'max' with this model. Supported values are: 'low', 'medium', and 'high'.",
  'unsupported_value'
))
assert.deepEqual(openaiMax, { kind: 'value', supportedLevels: ['low', 'medium', 'high'], rejectedLevel: 'max' })
const openaiPlan = planReasoningEffortFallback(openaiMax, 'max', { supportedLevels: [] })
assert.equal(openaiPlan.nextEffort, 'high')
assert.deepEqual(openaiPlan.supportedLevels, ['low', 'medium', 'high'])
checks.push('OpenAI unsupported-value errors parse the exact allowlist and map max to the nearest high tier')

const pydantic = getReasoningEffortRejection(http400(
  "1 validation error for ChatCompletionRequest\nreasoning_effort\n  Input should be 'low', 'medium' or 'high' [type=literal_error, input_value='ultra', input_type=str]",
  undefined
))
assert.equal(pydantic.kind, 'value')
assert.deepEqual(pydantic.supportedLevels, ['low', 'medium', 'high'])
assert.equal(pydantic.rejectedLevel, 'ultra', 'input_value in Pydantic diagnostics is the rejected value, not an allowed option')

const noAllowlist = getReasoningEffortRejection(http400("Invalid reasoning_effort value 'max': value is not supported"))
assert.equal(noAllowlist.kind, 'value')
assert.deepEqual(planReasoningEffortFallback(noAllowlist, 'max', { supportedLevels: [] }), {
  nextEffort: 'high', parameterUnsupported: false,
})

for (const message of [
  'Unrecognized request argument supplied: reasoning_effort',
  'reasoning_effort: Extra inputs are not permitted [type=extra_forbidden, input_value=\'high\', input_type=str]',
  'Invalid parameter: reasoning_effort is not supported for this model',
  "Unknown parameter: 'reasoning_effort'",
]) {
  assert.deepEqual(getReasoningEffortRejection(http400(message)), { kind: 'parameter' }, message)
}
assert.equal(planReasoningEffortFallback({ kind: 'parameter' }, 'high', { supportedLevels: [] }).parameterUnsupported, true)
assert.equal(planReasoningEffortFallback({ kind: 'parameter' }, undefined, { supportedLevels: [] }), null,
  'Omitting the parameter when it was already omitted never triggers a pointless retry')

assert.equal(getReasoningEffortRejection(http400('Invalid max_tokens: must be between 1 and 4096')), null)
assert.equal(getReasoningEffortRejection(http400("This model's maximum context length is 65536 tokens. However, you requested 982804 tokens.")), null)
assert.equal(getReasoningEffortRejection(new ApiError('http', 'Invalid API key', 401)), null)
assert.equal(getReasoningEffortRejection(new ApiError('http', 'reasoning_effort limit reached', 429)), null)
checks.push('Pydantic literal/extra-field errors, parameter-unsupported errors are classified accurately; token/auth/429 errors are ignored')

// ---------- 2. 通用 /models 元数据查询 ----------
const metadataCalls = []
globalThis.fetch = async (url, init) => {
  metadataCalls.push({ url: String(url), auth: new Headers(init.headers).get('Authorization') })
  return Response.json({
    data: [
      { id: 'plain-model' },
      { id: 'deepseek-style', effort: { supported_levels: ['low', 'high', 'none', 'bogus', 'high'], default_level: 'high' } },
      { id: 'openrouter-style', reasoning: { supported_efforts: ['max', 'high', 'low'], default_effort: 'high', mandatory: false } },
      { id: 'openrouter-no-efforts', reasoning: { supported_efforts: ['none'] } },
    ],
  })
}
const compatibleProfiles = await fetchCompatibleModelReasoningLevels('custom-key', 'https://openrouter.example.test/api/v1')
assert.equal(metadataCalls.length, 1)
assert.equal(metadataCalls[0].url, 'https://openrouter.example.test/api/v1/models')
assert.equal(metadataCalls[0].auth, 'Bearer custom-key')
assert.deepEqual(compatibleProfiles, {
  'deepseek-style': { supportedLevels: ['low', 'high'], defaultLevel: 'high' },
  'openrouter-style': { supportedLevels: ['max', 'high', 'low'], defaultLevel: 'high' },
})
checks.push('fetchCompatibleModelReasoningLevels queries the provider own /models endpoint and parses both DeepSeek and OpenRouter effort schemas')

// ---------- 3. 真实 store.sendMessage 链路：报错自适应、持久化与一次重试上限 ----------
settings.setContextMemoryEnabled(false)
settings.setSearch(false)
settings.setThinking(true)
await store.initChat()

let fetchBehavior = () => { throw new Error('Unexpected fetch in adaptive test') }
globalThis.fetch = (url, init) => {
  const body = JSON.parse(init.body)
  return fetchBehavior(String(url), body, init)
}

const sseResponse = (text) => new Response(new ReadableStream({
  start(controller) {
    const enc = new TextEncoder()
    controller.enqueue(enc.encode(`data: ${JSON.stringify({ id: 'adaptive-msg', model: 'm', choices: [{ index: 0, delta: { content: text }, finish_reason: 'stop' }] })}\n\n`))
    controller.enqueue(enc.encode('data: [DONE]\n\n'))
    controller.close()
  },
}), { headers: { 'Content-Type': 'text/event-stream' } })

const anthropicSse = (text) => {
  const events = [
    ['message_start', { type: 'message_start', message: { id: 'msg-1', model: 'claude-like-model' } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } }],
    ['message_stop', { type: 'message_stop' }],
  ]
  return new Response(events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''), {
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

const runTurn = async (sessionId, text) => {
  const before = store.useChatStore.getState().sessionCache[sessionId]?.messages.filter(m => m.role === 'user').length ?? 0
  if (sessionId) {
    drafts.setDraftText(sessionId, text)
    assert.equal(store.sendMessage(sessionId), true)
  } else {
    drafts.setDraftText(null, text)
    assert.equal(store.sendMessage(null), true)
  }
  const sid = sessionId ?? store.useChatStore.getState().activeId
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { unsub(); reject(new Error('Timed out waiting for reply')) }, 8000)
    const check = (state) => {
      const reply = state.sessionCache[sid]?.messages.filter(m => m.role === 'assistant').at(-1)
      if (Object.keys(state.streaming).length === 0 && (state.sessionCache[sid]?.messages.filter(m => m.role === 'user').length ?? 0) > before && reply && !['pending', 'streaming'].includes(reply.status)) {
        clearTimeout(timer)
        unsub()
        resolve()
      }
    }
    const unsub = store.useChatStore.subscribe(check)
    check(store.useChatStore.getState())
  })
  const session = store.useChatStore.getState().sessionCache[sid]
  const replies = session.messages.filter(m => m.role === 'assistant')
  return { sessionId: sid, reply: replies.at(-1) }
}

// A. OpenAI 第三方：max 400 -> high 成功，下一条直接发 high
const routeA = { apiBaseUrl: 'https://relay-a.example.test/v1', apiProtocol: 'openai', model: 'model-a' }
settings.setApiConnection({ apiKey: 'key-a', apiBaseUrl: routeA.apiBaseUrl, apiProtocol: 'openai', model: 'model-a', models: ['model-a'] })
settings.setModelReasoningProfile(routeA, 'model-a', { supportedLevels: ['low', 'medium', 'high', 'max'], defaultLevel: 'medium', selectedLevel: 'max' })
settings.setModelReasoningEffort(routeA, 'model-a', 'max')
const bodiesA = []
fetchBehavior = async (url, body) => {
  bodiesA.push(body)
  if (body.reasoning_effort === 'max') {
    return Response.json({ error: { message: "Unsupported value: 'reasoning_effort' does not support 'max' with this model. Supported values are: 'low', 'medium', and 'high'.", code: 'unsupported_value' } }, { status: 400 })
  }
  return sseResponse('适配后回答成功')
}
const firstA = await runTurn(null, '第一问：档位测试')
assert.equal(bodiesA.length, 2)
assert.equal(bodiesA[0].reasoning_effort, 'max')
assert.equal(bodiesA[1].reasoning_effort, 'high')
assert.equal(firstA.reply.status, 'done')
assert.equal(firstA.reply.reasoningEffort, 'high')
const learnedA = settings.getModelReasoningProfile(routeA, 'model-a')
assert.deepEqual(learnedA.supportedLevels, ['low', 'medium', 'high'])
assert.equal(learnedA.selectedLevel, 'high')
assert.equal(learnedA.learned, true)

bodiesA.length = 0
const secondA = await runTurn(firstA.sessionId, '第二问：直接命中已学档位')
assert.equal(bodiesA.length, 1, 'Subsequent turns send the learned level directly without repeating the 400')
assert.equal(bodiesA[0].reasoning_effort, 'high')
assert.equal(secondA.reply.status, 'done')
checks.push('OpenAI sendMessage auto-retries max->high on a 400 allowlist rejection, saves the learned profile, and sends high directly next turn')

// B. 不支持参数本身：自动去参重试 + 下一条直接省略参数 + 冷启动持久化
const routeB = { apiBaseUrl: 'https://relay-b.example.test/v1', apiProtocol: 'openai', model: 'model-b' }
settings.setApiConnection({ apiKey: 'key-b', apiBaseUrl: routeB.apiBaseUrl, apiProtocol: 'openai', model: 'model-b', models: ['model-b'] })
settings.setModelReasoningEffort(routeB, 'model-b', 'high')
const bodiesB = []
fetchBehavior = async (url, body) => {
  bodiesB.push(body)
  if ('reasoning_effort' in body) {
    return Response.json({ error: { message: 'Unrecognized request argument supplied: reasoning_effort', code: 'unknown_parameter' } }, { status: 400 })
  }
  return sseResponse('去参后成功')
}
const firstB = await runTurn(null, '不支持参数的模型')
assert.equal(bodiesB.length, 2)
assert.equal(bodiesB[0].reasoning_effort, 'high')
assert.equal('reasoning_effort' in bodiesB[1], false)
assert.equal(firstB.reply.status, 'done')
const profileB = settings.getModelReasoningProfile(routeB, 'model-b')
assert.equal(profileB.parameterUnsupported, true)
assert.equal(profileB.selectedLevel, undefined)

const settingsReloaded = await import(new URL('services/settings.ts?reasoning-adaptive-reload', sourceRoot))
assert.equal(settingsReloaded.getModelReasoningProfile(routeB, 'model-b').parameterUnsupported, true, 'parameterUnsupported survives a cold reload')

bodiesB.length = 0
const secondB = await runTurn(firstB.sessionId, '下一轮直接省略参数')
assert.equal(bodiesB.length, 1)
assert.equal('reasoning_effort' in bodiesB[0], false)
assert.equal(secondB.reply.status, 'done')
checks.push('Unsupported-parameter rejection omits reasoning_effort on retry, persists across reload, and omits it from turn one on later turns')

// C. Anthropic Messages 兼容协议：output_config.effort 被拒 -> 就近回退
const routeC = { apiBaseUrl: 'https://anthropic-c.example.test', apiProtocol: 'deepseek', model: 'claude-like-model' }
settings.setApiConnection({ apiKey: 'key-c', apiBaseUrl: routeC.apiBaseUrl, apiProtocol: 'deepseek', model: 'claude-like-model', models: ['claude-like-model'] })
settings.setModelReasoningProfile(routeC, 'claude-like-model', { supportedLevels: ['low', 'medium', 'high'], defaultLevel: 'low', selectedLevel: 'medium' })
settings.setModelReasoningEffort(routeC, 'claude-like-model', 'medium')
const bodiesC = []
fetchBehavior = async (url, body) => {
  assert.ok(url.endsWith('/anthropic/v1/messages'))
  bodiesC.push(body)
  if (body.output_config?.effort === 'medium') {
    return Response.json({ error: { message: "output_config.effort: Input should be 'low' or 'high' [type=literal_error, input_value='medium', input_type=str]" } }, { status: 422 })
  }
  return anthropicSse('Anthropic 回退成功')
}
const firstC = await runTurn(null, 'Anthropic 档位被拒')
assert.equal(bodiesC.length, 2)
assert.equal(bodiesC[0].output_config.effort, 'medium')
assert.equal(bodiesC[1].output_config.effort, 'low', 'Tie between low and high resolves deterministically to the lower level')
assert.equal(firstC.reply.status, 'done')
checks.push('Anthropic-compatible output_config.effort rejections on 422 also learn and retry with an adjusted effort')

// D. 只自动重试一次：连续被拒后如实报错；非档位 400 与已收内容后的错误绝不重试
const routeD = { apiBaseUrl: 'https://relay-d.example.test/v1', apiProtocol: 'openai', model: 'model-d' }
settings.setApiConnection({ apiKey: 'key-d', apiBaseUrl: routeD.apiBaseUrl, apiProtocol: 'openai', model: 'model-d', models: ['model-d'] })
settings.setModelReasoningEffort(routeD, 'model-d', 'max')
let countD = 0
fetchBehavior = async () => {
  countD += 1
  return Response.json({ error: { message: "Unsupported value: 'reasoning_effort' does not support 'max' or 'high'. Supported values are: 'high'." } }, { status: 400 })
}
const failD = await runTurn(null, '持续被拒')
assert.equal(countD, 2, 'A second reasoning_effort rejection is not retried automatically')
assert.equal(failD.reply.status, 'error')

countD = 0
fetchBehavior = async () => {
  countD += 1
  return Response.json({ error: { message: 'Invalid max_tokens: too large' } }, { status: 400 })
}
const unrelatedD = await runTurn(failD.sessionId, '无关 400')
assert.equal(countD, 1)
assert.equal(unrelatedD.reply.status, 'error')

countD = 0
fetchBehavior = async () => {
  countD += 1
  const enc = new TextEncoder()
  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(enc.encode(`data: ${JSON.stringify({ id: 'mid', choices: [{ index: 0, delta: { content: '已输出一半' }, finish_reason: null }] })}\n\n`))
      controller.enqueue(enc.encode(`data: ${JSON.stringify({ error: { message: "Unsupported value: 'reasoning_effort' does not support 'high'" } })}\n\n`))
      controller.close()
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } })
}
const midStreamD = await runTurn(failD.sessionId, '流中报错不重发')
assert.equal(countD, 1, 'Once content blocks have arrived, automatic effort retry never replays the generation')
assert.equal(midStreamD.reply.status, 'error')
checks.push('Effort retry is bounded to one pre-content retry per reply and never fires on unrelated errors or mid-stream failures')

console.log(JSON.stringify({ passed: true, checks, scope: 'Pure parser/planner, compatible /models metadata parsing, settings persistence, and real sendMessage retry flows with mocked fetch and fake IndexedDB' }, null, 2))
