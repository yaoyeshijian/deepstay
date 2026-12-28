import { useTranslate } from '../../i18n/index.js'
import {
  setAutoPinMemory,
  setContextMemoryEnabled,
  setReplayMemorySnapshots,
  useSettings,
} from '../../services/settings.js'
import settingsStyles from './Settings.module.css'
import appearanceStyles from './AppearanceSetting.module.css'

export const ContextMemorySetting = () => {
  const t = useTranslate()
  const enabled = useSettings((state) => state.contextMemoryEnabled)
  const replaySnapshots = useSettings((state) => state.replayMemorySnapshots)
  const autoPin = useSettings((state) => state.autoPinMemory)
  return (
    <div className={settingsStyles.cell}>
      <div className={appearanceStyles.row}>
        <label className={settingsStyles.label} htmlFor="context-memory-enabled">
          {t('contextMemoryLabel')}
        </label>
        <input
          id="context-memory-enabled"
          type="checkbox"
          role="switch"
          checked={enabled}
          className={appearanceStyles.switch}
          title={t('contextMemoryManualHint')}
          onChange={(event) => setContextMemoryEnabled(event.target.checked)}
        />
      </div>
      <div className={appearanceStyles.row}>
        <label className={settingsStyles.label} htmlFor="replay-memory-snapshots" title={t('replayMemorySnapshotsHint')}>
          {t('replayMemorySnapshotsLabel')}
        </label>
        <input
          id="replay-memory-snapshots"
          type="checkbox"
          role="switch"
          checked={replaySnapshots}
          className={appearanceStyles.switch}
          title={t('replayMemorySnapshotsHint')}
          onChange={(event) => setReplayMemorySnapshots(event.target.checked)}
        />
      </div>
      <div className={appearanceStyles.row}>
        <label className={settingsStyles.label} htmlFor="auto-pin-memory" title={t('autoPinMemoryHint')}>
          {t('autoPinMemoryLabel')}
        </label>
        <input
          id="auto-pin-memory"
          type="checkbox"
          role="switch"
          checked={autoPin}
          className={appearanceStyles.switch}
          title={t('autoPinMemoryHint')}
          onChange={(event) => setAutoPinMemory(event.target.checked)}
        />
      </div>
    </div>
  )
}
