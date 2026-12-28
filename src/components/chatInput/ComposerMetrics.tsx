import { useState } from 'react'
import type { ContextMemoryRetention } from '../../services/chat/memoryTypes.js'
import { DEFAULT_CONTEXT_WINDOW } from '../../services/api/generation.js'
import { getReplyMetrics, type ContextEstimate } from '../../services/chat/replyMetrics.js'
import type { AssistantMessage } from '../../services/chat/types.js'
import { useSettings } from '../../services/settings.js'
import { useTranslate } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import styles from './ComposerMetrics.module.css'

export const ComposerMetrics = ({
  latestReply,
  estimatedContext,
  requestBudget,
  estimating,
  empty,
  compactDisabled,
  progress,
  retention,
  onSelectRetention,
  onCompact,
  onStop,
}: {
  latestReply?: AssistantMessage
  estimatedContext?: ContextEstimate
  requestBudget?: number
  estimating?: boolean
  empty: boolean
  compactDisabled: boolean
  progress?: string
  retention?: ContextMemoryRetention
  onSelectRetention?: (value: ContextMemoryRetention) => void
  onCompact: () => void
  onStop?: () => void
}) => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const windowTokens = useSettings((state) => state.generation.contextTokens) ?? DEFAULT_CONTEXT_WINDOW
  const [open, setOpen] = useState(false)
  const [retentionOpen, setRetentionOpen] = useState(false)
  const metrics = getReplyMetrics(latestReply)
  const pending = latestReply?.status === 'pending' || latestReply?.status === 'streaming'
  const context = getReplyMetrics(undefined, estimatedContext)?.context
  const occupied = context?.occupied ?? (empty ? 0 : undefined)
  const ratio = occupied === undefined ? undefined : occupied / windowTokens
  const speed =
    metrics?.tokensPerSecond?.toLocaleString(locale, { maximumFractionDigits: 1 }) ?? '–'
  const cacheHit =
    metrics?.cacheHitPercentage === undefined
      ? undefined
      : (metrics.cacheHitPercentage * 100).toLocaleString(locale, { maximumFractionDigits: 1 })
  const percentage =
    ratio?.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 }) ?? '–'
  const tokens = (count: number | undefined) => count?.toLocaleString(locale) ?? '–'

  const shortLabels: Record<ContextMemoryRetention, 'composerRetentionEconomy' | 'composerRetentionBalanced' | 'composerRetentionFidelity'> = {
    economy: 'composerRetentionEconomy',
    balanced: 'composerRetentionBalanced',
    fidelity: 'composerRetentionFidelity',
  }
  const fullLabels: Record<ContextMemoryRetention, 'contextMemoryRetentionEconomy' | 'contextMemoryRetentionBalanced' | 'contextMemoryRetentionFidelity'> = {
    economy: 'contextMemoryRetentionEconomy',
    balanced: 'contextMemoryRetentionBalanced',
    fidelity: 'contextMemoryRetentionFidelity',
  }

  return (
    <div className={styles.row} data-composer-metrics="">
      {retention && onSelectRetention ? (
        <span className={styles.retentionWrap}>
          <button
            type="button"
            className={styles.retentionButton}
            aria-haspopup="menu"
            aria-expanded={retentionOpen}
            aria-label={t('contextMemoryRetentionLabel')}
            title={t('contextMemoryRetentionHint')}
            onClick={() => setRetentionOpen((value) => !value)}
          >
            {t(shortLabels[retention])}
          </button>
          {retentionOpen ? (
            <div className={styles.retentionMenu} role="menu" aria-label={t('contextMemoryRetentionLabel')}>
              {(['economy', 'balanced', 'fidelity'] as const).map((value) => (
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={value === retention}
                  className={value === retention ? styles.retentionOptionActive : styles.retentionOption}
                  key={value}
                  onClick={() => {
                    setRetentionOpen(false)
                    onSelectRetention(value)
                  }}
                >
                  {t(fullLabels[value])}
                </button>
              ))}
            </div>
          ) : null}
        </span>
      ) : null}
      <span title={t('composerReplySpeed')}>{t('composerSpeed', { speed })}</span>
      {cacheHit === undefined ? null : <span>{t('composerCacheHit', { percentage: cacheHit })}</span>}
      <button
        className={styles.contextButton}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        {pending ? t('composerContextPending') : estimating ? t('composerContextEstimating') : !estimatedContext ? t('composerNoUsage') : t('composerContextPercent', {
          percentage:
            context?.reported === false ? t('composerEstimate', { value: percentage }) : percentage,
        })}
      </button>
      {open ? (
        <Modal
          title={t('composerContextTitle')}
          className={styles.modal}
          closable
          onClose={() => setOpen(false)}
          footer={
            onStop ? (
              <Button size="m" variant="outlined" onClick={onStop}>
                {t('composerStopCompaction')}
              </Button>
            ) : (
              <Button size="m" variant="outlined" disabled={compactDisabled} onClick={onCompact}>
                {t('composerCompact')}
              </Button>
            )
          }
        >
          <div className={styles.total}>
            <span>{t(pending ? 'composerUsagePending' : estimating ? 'composerContextEstimating' : !estimatedContext ? 'composerNoUsage' : 'composerNextRequestEstimate')}</span>
            <strong>
              {t('composerContextAmount', { used: tokens(occupied), window: tokens(windowTokens) })}
            </strong>
            {context?.reported === false ? <span>{t('composerEstimated')}</span> : null}
            {requestBudget !== undefined ? <span>{t('composerRequestBudget', { value: tokens(requestBudget) })}</span> : null}
            {metrics?.context.reported ? <span>{t('composerLastRequestAmount', { used: tokens(metrics.context.occupied) })}</span> : null}
          </div>
          <progress
            className={styles.meter}
            aria-label={t('composerContextTitle')}
            aria-valuetext={pending ? t('composerContextPending') : estimating ? t('composerContextEstimating') : !estimatedContext ? t('composerNoUsage') : percentage}
            value={Math.min(occupied ?? 0, windowTokens)}
            max={windowTokens}
          />
          <dl className={styles.breakdown}>
            <div>
              <dt>{t('composerContextSystem')}</dt>
              <dd>{context?.system === undefined ? '–' : t('composerEstimate', { value: tokens(context.system) })}</dd>
            </div>
            <div>
              <dt>{t('composerContextTools')}</dt>
              <dd>{context?.tools === undefined ? '–' : t('composerEstimate', { value: tokens(context.tools) })}</dd>
            </div>
            <div>
              <dt>{t('composerContextMessages')}</dt>
              <dd>{context?.messages === undefined ? '–' : t('composerEstimate', { value: tokens(context.messages) })}</dd>
            </div>
          </dl>
          {progress ? <div role="status">{progress}</div> : null}
        </Modal>
      ) : null}
    </div>
  )
}
