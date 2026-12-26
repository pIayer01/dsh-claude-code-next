/**
 * Configuration form shown on the DSH Plugins page under the dsh-claude-code
 * bundle: the `pathToClaudeCodeExecutable` input.
 *
 * The form is the Host entry `claude-code`'s shared settings form
 * (`ctx.configForms.get('claude-code')`, injected by `apply`). Its schema
 * field is declared volatile, so a save is committed into the running plugin
 * without a restart and the next `claude_code` call uses the new executable.
 * The field stays optional: leaving it empty clears the override and falls
 * back to auto-detection (VS Code extension binary → SDK bundled binary → PATH).
 */
import { useId, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { ConfigFormClient, ConfigFormSnapshot, SettingsPathOp } from './types.js'
import { CSS } from './styles.js'
import { t, tf } from './locales.js'

/** Host entry id of the plugin row (the settings namespace) and the field edited here. */
export const CONFIG_ENTRY_ID = 'claude-code'
export const EXECUTABLE_FIELD = 'pathToClaudeCodeExecutable'

export interface PluginConfigProps {
  /** Shared settings form for the Host entry `claude-code`, injected by `apply`. */
  form: ConfigFormClient<Record<string, unknown>>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function acceptedPath(snapshot: ConfigFormSnapshot<Record<string, unknown>>): string {
  const value = isRecord(snapshot.value) ? snapshot.value[EXECUTABLE_FIELD] : undefined
  return typeof value === 'string' ? value : ''
}

function isOverridden(snapshot: ConfigFormSnapshot<Record<string, unknown>>): boolean {
  return isRecord(snapshot.user) && Object.prototype.hasOwnProperty.call(snapshot.user, EXECUTABLE_FIELD)
}

export function PluginConfig(props: PluginConfigProps): ReactNode {
  const { form } = props
  const snapshot = useSyncExternalStore(
    (listener) => form.subscribe(listener),
    () => form.getSnapshot(),
    () => form.getSnapshot(),
  )
  const inputId = useId()
  const accepted = acceptedPath(snapshot)
  const manual = isOverridden(snapshot)
  // null = show the accepted value; a string = the user's unsaved edit.
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const [saved, setSaved] = useState(false)
  const value = draft ?? accepted
  const disabled = !snapshot.writable || saving || snapshot.status !== 'ready'
  const dirty = draft !== null && draft.trim() !== accepted.trim()

  const submit = async (next: string | null) => {
    if (saving || !snapshot.writable) return
    const text = (next ?? value).trim()
    const ops: SettingsPathOp[] = text === ''
      ? [{ op: 'unset', path: [EXECUTABLE_FIELD] }]
      : [{ op: 'set', path: [EXECUTABLE_FIELD], value: text }]
    setSaving(true)
    setFailed(false)
    setSaved(false)
    let ok = false
    try {
      ok = await form.mutate(ops, snapshot.revision)
    } catch {
      ok = false
    }
    setSaving(false)
    if (ok) {
      setDraft(null)
      setSaved(true)
    } else {
      setFailed(true)
    }
  }

  let effective: string
  if (snapshot.status === 'loading') effective = t('config.loading')
  else if (snapshot.status === 'unavailable') effective = t('config.unavailable')
  else if (manual && accepted !== '') effective = tf('config.effective.manual', accepted)
  else effective = t('config.effective.auto')

  return (
    <div className={CSS.config} data-claude-code-config>
      <div className={CSS.configHead}>
        <span className={CSS.configTitle}>{t('config.title')}</span>
        <span
          className={CSS.configState}
          data-claude-code-state={manual ? 'manual' : 'auto'}
          title={manual ? accepted : undefined}
        >
          {effective}
        </span>
      </div>
      <label className={CSS.configLabel} htmlFor={inputId}>{t('config.path.label')}</label>
      <div className={CSS.configRow}>
        <input
          id={inputId}
          type="text"
          className={CSS.configInput}
          value={value}
          placeholder={t('config.path.placeholder')}
          spellCheck={false}
          autoComplete="off"
          disabled={disabled}
          aria-invalid={failed || undefined}
          onChange={(event) => {
            setDraft(event.currentTarget.value)
            setSaved(false)
            setFailed(false)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              void submit(null)
            }
          }}
        />
        <button
          type="button"
          className={CSS.configSave}
          data-claude-code-action="save"
          disabled={disabled || !dirty}
          onClick={() => { void submit(null) }}
        >
          {saving ? t('config.saving') : t('config.save')}
        </button>
        <button
          type="button"
          className={CSS.configClear}
          data-claude-code-action="clear"
          disabled={disabled || (!manual && draft === null)}
          onClick={() => { setDraft(''); void submit('') }}
        >
          {t('config.clear')}
        </button>
      </div>
      <p className={CSS.configHint}>{t('config.hint')}</p>
      {failed ? <p className={CSS.configError} role="status">{t('config.failed')}</p> : null}
      {saved && !dirty ? <p className={CSS.configNote} role="status">{t('config.saved')}</p> : null}
    </div>
  )
}
