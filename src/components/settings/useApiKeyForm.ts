import { useEffect, useRef, useState } from 'react'
import { ApiError, fetchCompatibleModelReasoningLevels, fetchModels, fetchOfficialModelReasoningLevels } from '../../services/api/client.js'
import { DEEPSEEK_OFFICIAL_API_URL, InsecurePublicApiUrlError, normalizeApiBaseUrl } from '../../services/api/connection.js'
import { classifyApiError } from '../../services/api/errors.js'
import { DEFAULT_DEEPSEEK_SEARCH_API_BASE_URL, getActiveModelPreset, setApiConnection, setModelReasoningProfile, useSettings, type ApiProtocol, type ModelPreset } from '../../services/settings.js'
import { useChatStore } from '../../services/chat/store.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'

/** 测试使用当前输入；地址、Key 和模型确认后一起保存。 */
export const useApiKeyForm = () => {
  const t = useTranslate()
  const saved = useSettings.getState()
  const savedPreset = getActiveModelPreset(saved)
  const [value, setValue] = useState(saved.apiKey ?? '')
  const [baseUrl, setBaseUrl] = useState(
    saved.apiProtocol === 'deepseek' ? DEEPSEEK_OFFICIAL_API_URL : saved.apiBaseUrl
  )
  const [protocol, setProtocol] = useState<ApiProtocol>(saved.apiProtocol)
  const [model, setModel] = useState(saved.model)
  const [models, setModels] = useState(saved.models)
  const [searchApiKey, setSearchApiKey] = useState(savedPreset?.searchApi?.apiKey ?? '')
  const [searchApiBaseUrl, setSearchApiBaseUrl] = useState(savedPreset?.searchApi?.baseUrl ?? DEFAULT_DEEPSEEK_SEARCH_API_BASE_URL)
  const [searchApiCount, setSearchApiCount] = useState(savedPreset?.searchApi?.count ?? 10)
  const [busy, setBusy] = useState<'test' | 'models' | null>(null)
  const [status, setStatus] = useState<{ key: TranslationKey; error?: boolean } | null>(null)
  const [failure, setFailure] = useState<unknown>(null)
  const task = useRef<AbortController | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; task.current?.abort() }
  }, [])

  const changeConnection = (change: () => void) => {
    task.current?.abort()
    task.current = null
    setBusy(null)
    setModels([])
    setFailure(null)
    setStatus(null)
    change()
  }

  const invalidUrlMessage = (error: unknown): TranslationKey =>
    error instanceof InsecurePublicApiUrlError ? 'apiHttpPrivateOnly' : 'apiUrlInvalid'

  const run = async (action: 'test' | 'models') => {
    if (task.current) {
      return
    }
    let url: string
    try { url = normalizeApiBaseUrl(baseUrl) } catch (error) {
      setStatus({ key: invalidUrlMessage(error), error: true }); return
    }
    if (!value.trim()) { setStatus({ key: 'apiKeyRequired', error: true }); return }
    const controller = new AbortController()
    task.current = controller
    setBusy(action)
    setStatus(null)
    setFailure(null)
    try {
      const officialHost = new URL(url).hostname === 'api.deepseek.com'
      const reasoningTask: ReturnType<typeof fetchOfficialModelReasoningLevels> = action === 'models'
        ? (officialHost
            ? fetchOfficialModelReasoningLevels(value.trim(), url, controller.signal)
            : fetchCompatibleModelReasoningLevels(value.trim(), url, controller.signal)).catch(() => null)
        : Promise.resolve(null)
      const [available, reasoningProfiles] = await Promise.all([
        fetchModels(value.trim(), url, controller.signal),
        reasoningTask,
      ])
      if (!alive.current || task.current !== controller) {
        return
      }
      if (action === 'models') {
        setModels(available)
        if (reasoningProfiles) {
          for (const modelId of available) {
            const profile = reasoningProfiles[modelId]
            // 官方元数据为准可清空旧项；第三方只写入明确查到的模型，避免抹掉报错学到的档位。
            if (officialHost || profile) {
              setModelReasoningProfile(
                { apiBaseUrl: url, apiProtocol: protocol, model: modelId },
                modelId,
                profile ?? { supportedLevels: [] }
              )
            }
          }
        }
        if (!available.includes(model)) {
          setModel(available[0] ?? model)
        }
      }
      setStatus({ key: action === 'models' ? 'apiModelsLoaded' : 'apiConnectionOk' })
    } catch (error) {
      if (alive.current && task.current === controller) {
        setFailure(error)
      }
    } finally {
      if (alive.current && task.current === controller) { task.current = null; setBusy(null) }
    }
  }

  const submit = () => {
    if (busy || Object.keys(useChatStore.getState().streaming).length > 0) {
      return
    }
    let url: string
    try { url = normalizeApiBaseUrl(baseUrl) } catch (error) {
      setStatus({ key: invalidUrlMessage(error), error: true }); return
    }
    if (!value.trim() || !model.trim()) {
      setStatus({ key: !value.trim() ? 'apiKeyRequired' : 'apiModelRequired', error: true }); return
    }
    setApiConnection({ apiKey: value.trim(), apiBaseUrl: url, apiProtocol: protocol, model: model.trim(), models })
    setBaseUrl(url)
    setFailure(null)
    setStatus({ key: 'apiConnectionSaved' })
  }

  const loadPreset = (preset: ModelPreset) => changeConnection(() => {
    setValue(preset.apiKey)
    setBaseUrl(preset.apiBaseUrl)
    setProtocol(preset.apiProtocol)
    setModel(preset.model)
    setModels(preset.models)
    setSearchApiKey(preset.searchApi?.apiKey ?? '')
    setSearchApiBaseUrl(preset.searchApi?.baseUrl ?? DEFAULT_DEEPSEEK_SEARCH_API_BASE_URL)
    setSearchApiCount(preset.searchApi?.count ?? 10)
  })

  const error = failure === null ? null
    : classifyApiError(failure) === 'unauthorized' ? t('apiKeyInvalid')
      : failure instanceof ApiError && failure.localMessage
        ? t(failure.localMessage.key, failure.localMessage.params)
        : t('apiKeyVerificationFailed', {
          message: failure instanceof Error ? failure.message : String(failure),
        })
  return {
    value, setValue: (next: string) => changeConnection(() => setValue(next)),
    searchApiKey, setSearchApiKey,
    searchApiBaseUrl, setSearchApiBaseUrl,
    searchApiCount, setSearchApiCount,
    baseUrl, setBaseUrl: (next: string) => changeConnection(() => setBaseUrl(next)),
    protocol, setProtocol: (next: ApiProtocol) => changeConnection(() => {
      setProtocol(next)
      if (next === 'deepseek') {
        setBaseUrl(DEEPSEEK_OFFICIAL_API_URL)
      }
    }),
    model, setModel: (next: string) => { setModel(next); setStatus(null) },
    models, busy, error, status, run, submit, loadPreset,
  }
}
