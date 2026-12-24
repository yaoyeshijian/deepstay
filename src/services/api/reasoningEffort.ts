import { ApiError } from './http.js'
import { reasoningEffortLevels, type ReasoningEffort } from './types.js'

/**
 * 从 400/422 或流内错误中识别「推理强度档位或参数本身被拒绝」，
 * 用于第三方 OpenAI / Anthropic 兼容接口的被动学习与一次自动回退重试。
 */
export type ReasoningEffortRejection =
  | { kind: 'parameter' }
  | { kind: 'value'; supportedLevels?: ReasoningEffort[]; rejectedLevel?: ReasoningEffort }

export type ReasoningEffortPlan = {
  nextEffort?: ReasoningEffort
  parameterUnsupported: boolean
  /** 仅在服务端给出允许列表（或已有列表可剔除坏档位）时提供；否则保持原显示列表不变。 */
  supportedLevels?: ReasoningEffort[]
  visibleLevels?: ReasoningEffort[]
}

const FIELD_PATTERN = /reasoning[_\s.-]?effort|output_config(?:\.effort)?/i

const LEVEL_PATTERN = /\b(none|minimal|low|medium|high|xhigh|max|ultra)\b/gi

const LIST_MARKER_PATTERN = /\b(?:supported\s+(?:values?|levels?|efforts?|options?)(?:\s+(?:are|is|includes?))?|allowed\s+(?:values?|levels?)|valid\s+(?:values?|levels?)|expected(?:\s+(?:values?|one\s+of))?|must\s+be\s+one\s+of|input\s+should\s+be|one\s+of(?:\s+the\s+following)?|choices?\s+are)\s*[:=]?\s*/gi

const PARAMETER_STRONG_PATTERN = /extra_forbidden|extra\s+inputs?\s+are\s+not\s+permitted|additional\s+propert(?:y|ies)\s+(?:is|are)?\s*not\s+allowed|unrecognized\s+(?:request\s+)?(?:argument|parameter|field)\s+(?:supplied)?|unknown\s+parameter|unsupported_parameter|unsupported\s+parameter/i

const VALUE_SIGNAL_PATTERN = /invalid\s+(?:value|level|effort)|invalid\s+reasoning[_\s.-]?effort|unsupported\s+(?:value|level)|not\s+(?:a\s+)?valid\s+(?:value|level|reasoning)|\bvalue\s+['"]?[a-z]+['"]?\s+is\s+not\s+(?:supported|valid|allowed)|does\s+not\s+support\s+['"]|input\s+should\s+be|must\s+be\s+one\s+of|expected\s+['"]|literal_error|enum_error|only\s+(?:support(?:s|ed)?\s*)?['"]?[a-z]+['"]?\s+is\s+supported/i

const PARAMETER_SIGNAL_PATTERN = /unsupported[_\s]+parameter|unrecognized\s+(?:request\s+)?(?:argument|parameter|field)|unknown\s+(?:parameter|field|argument|property)|extra\s+(?:inputs?|fields?|properties)|additional\s+propert(?:y|ies)|not\s+supported|does\s+not\s+support|is\s+not\s+(?:allowed|permitted)|not\s+(?:allowed|permitted)|unexpected\s+(?:parameter|field|argument)|must\s+not\s+(?:be\s+specified|be\s+provided|be\s+set)|cannot\s+be\s+(?:used|specified)/i

const LEVEL_ORDER = new Map<ReasoningEffort, number>(reasoningEffortLevels.map((level, index) => [level, index]))

const toLevels = (raw: Iterable<string>): ReasoningEffort[] => {
  const found = new Set<string>([...raw].map((item) => item.toLowerCase()))
  return reasoningEffortLevels.filter((level) => level !== 'none' && found.has(level))
}

const extractRejectedLevel = (message: string): ReasoningEffort | undefined => {
  const match =
    /\binput_value\s*=\s*['"]([a-z]+)['"]/i.exec(message) ??
    /does\s+not\s+support\s+['"]([a-z]+)['"]/i.exec(message) ??
    /(?:invalid|unsupported)\s+(?:value|level|effort)[^'"\n]{0,20}['"]([a-z]+)['"]/i.exec(message) ??
    /value\s+['"]([a-z]+)['"]\s+is\s+not\s+(?:valid|supported)/i.exec(message)
  const value = match?.[1]?.toLowerCase()
  return value && LEVEL_ORDER.has(value as ReasoningEffort) ? value as ReasoningEffort : undefined
}

const extractAllowlist = (message: string): ReasoningEffort[] | undefined => {
  LIST_MARKER_PATTERN.lastIndex = 0
  let marker: RegExpExecArray | null
  while ((marker = LIST_MARKER_PATTERN.exec(message)) !== null) {
    let tail = message.slice(marker.index + marker[0].length, marker.index + marker[0].length + 200)
    const stop = /\binput_value\b|\[type=|\binput_type\b/i.exec(tail)
    if (stop?.index !== undefined) {
      tail = tail.slice(0, stop.index)
    }
    tail = tail.split(/\.\s|[\n;。]/, 1)[0] ?? tail
    const tokens = [...tail.matchAll(LEVEL_PATTERN)].map((item) => item[1] ?? '')
    const levels = toLevels(tokens)
    if (levels.length > 0) {
      return levels
    }
  }
  const only = /only\s+(?:support(?:s|ed)?\s+)?['"]?([a-z]+)['"]?\s+(?:value\s+)?is\s+supported/i.exec(message)
  if (only?.[1]) {
    const levels = toLevels([only[1]])
    if (levels.length > 0) {
      return levels
    }
  }
  return undefined
}

export const getReasoningEffortRejection = (error: unknown): ReasoningEffortRejection | null => {
  if (!(error instanceof ApiError)) {
    return null
  }
  const { status, kind, providerCode, message } = error
  if (status !== undefined && status !== 200 && status !== 400 && status !== 422) {
    return null
  }
  if (status === undefined && kind !== 'stream' && kind !== 'protocol') {
    return null
  }
  if (kind === 'network' || kind === 'interrupted') {
    return null
  }
  const fieldMatch = FIELD_PATTERN.exec(message)
  if (!fieldMatch) {
    return null
  }
  const code = providerCode?.toLowerCase() ?? ''
  const valueCode = /invalid[_-]value|unsupported[_-]value|invalid[_-]enum|literal[_-]error|value[_-]error/.test(code)
  const parameterCode = /unsupported[_-]parameter|unknown[_-]parameter|unknown[_-]field/.test(code)
  if (PARAMETER_STRONG_PATTERN.test(message)) {
    return { kind: 'parameter' }
  }
  const rejectedLevel = extractRejectedLevel(message)
  const supportedLevels = extractAllowlist(message)
  const valueSignal = valueCode || VALUE_SIGNAL_PATTERN.test(message) || Boolean(supportedLevels?.length)
  if (valueSignal) {
    return {
      kind: 'value',
      ...(supportedLevels?.length ? { supportedLevels } : {}),
      ...(rejectedLevel ? { rejectedLevel } : {}),
    }
  }
  const fieldIndex = fieldMatch.index ?? 0
  const nearField = (pattern: RegExp): boolean => {
    const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
    for (const match of message.matchAll(new RegExp(pattern.source, flags))) {
      if (match.index !== undefined && Math.abs(match.index - fieldIndex) <= 140) {
        return true
      }
    }
    return false
  }
  if (parameterCode || nearField(PARAMETER_SIGNAL_PATTERN)) {
    return { kind: 'parameter' }
  }
  return null
}

const DEFAULT_FALLBACK_POOL: readonly ReasoningEffort[] = ['high', 'medium', 'low']

export const planReasoningEffortFallback = (
  rejection: ReasoningEffortRejection,
  currentEffort: ReasoningEffort | undefined,
  profile: { supportedLevels: readonly ReasoningEffort[] }
): ReasoningEffortPlan | null => {
  if (rejection.kind === 'parameter') {
    if (currentEffort === undefined) {
      return null
    }
    return { nextEffort: undefined, parameterUnsupported: true }
  }
  const rejected = rejection.rejectedLevel ?? currentEffort
  const excluded = new Set<ReasoningEffort>(rejected ? [rejected] : [])
  const serverList = rejection.supportedLevels?.length ? rejection.supportedLevels : undefined
  const profileList = profile.supportedLevels.length > 0 ? profile.supportedLevels : undefined
  const pool = serverList ?? profileList ?? DEFAULT_FALLBACK_POOL
  let candidates = pool.filter((level) => level !== 'none' && !excluded.has(level))
  if (candidates.length === 0 && !serverList) {
    candidates = DEFAULT_FALLBACK_POOL.filter((level) => !excluded.has(level))
  }
  const rankOf = (level: ReasoningEffort) => LEVEL_ORDER.get(level) ?? 0
  candidates = [...new Set(candidates)].sort((a, b) => rankOf(a) - rankOf(b))
  const anchor = currentEffort && currentEffort !== 'none' ? currentEffort : 'medium'
  const anchorIndex = rankOf(anchor)
  let nextEffort: ReasoningEffort | undefined
  let bestDistance = Infinity
  for (const candidate of candidates) {
    const distance = Math.abs(rankOf(candidate) - anchorIndex)
    if (distance < bestDistance) {
      bestDistance = distance
      nextEffort = candidate
    }
  }
  const narrowed = serverList ?? profileList?.filter((level) => level !== rejected)
  const levels = narrowed && narrowed.length > 0 ? narrowed : undefined
  if (!nextEffort) {
    return { parameterUnsupported: !serverList, ...(levels ? { supportedLevels: levels, visibleLevels: levels } : {}) }
  }
  return {
    nextEffort,
    parameterUnsupported: false,
    ...(levels ? { supportedLevels: levels, visibleLevels: levels } : {}),
  }
}
