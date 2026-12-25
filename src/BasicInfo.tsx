import React, { useEffect, useState } from 'react'
import { Check, Copy, TriangleAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { control } from './api.ts'
import { identifiers, label } from './diagnostics.ts'
import { locale } from './i18n.ts'

export function CopyButton({ text, name, all = false }: { text: string; name: string; all?: boolean }) {
  const { t } = useTranslation()
  const [feedback, setFeedback] = useState<{ ok: boolean }>()
  useEffect(() => {
    if (!feedback) return
    const timer = window.setTimeout(() => setFeedback(undefined), 2000)
    return () => window.clearTimeout(timer)
  }, [feedback])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setFeedback({ ok: true })
    } catch {
      setFeedback({ ok: false })
    }
  }
  const message = feedback
    ? t(feedback.ok ? 'Copied' : 'Copy failed. Select the text to copy manually.')
    : ''
  return (
    <button
      type="button"
      disabled={!text}
      onClick={copy}
      title={message || name}
      aria-label={name}
      className={feedback?.ok === false ? 'copy-error' : undefined}
    >
      {!feedback ? <Copy size={16} /> : feedback.ok ? <Check size={16} /> : <TriangleAlert size={16} />}
      {all && name}
      <span className="copy-status" role="status">
        {message}
      </span>
    </button>
  )
}

type Props = { stats: Record<string, string | number>; local?: boolean; stt: boolean }

export function BasicInfo({ stats, local, stt }: Props) {
  const { t } = useTranslation()
  const [appId, setAppId] = useState<string>()
  useEffect(() => {
    if (local) {
      setAppId(undefined)
      return
    }
    // Recheck the session on open and after switching tabs. Never persist this value.
    let revision = 0
    const refresh = async () => {
      const current = ++revision
      setAppId(undefined)
      if (document.hidden) return
      const config = await control<{ appId?: string }>('config?diagnostics=1', '').catch(() => undefined)
      if (current === revision) setAppId(config?.appId)
    }
    void refresh()
    document.addEventListener('visibilitychange', refresh)
    return () => {
      revision++
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [local])

  const fieldName = (key: string, zh: boolean) =>
    stt && key === 'uid' ? 'RTC UID' : label(key, zh)
  const rows = identifiers.map((key) => {
    const raw = key === 'appId' ? appId : stats[key]
    const value = raw == null || raw === '—' ? '' : String(raw)
    return { key, value, field: fieldName(key, locale() === 'zh-CN') }
  })
  const all = rows.some(({ value }) => value)
    ? rows.map(({ key, value }) => fieldName(key, false) + ': ' + (value || '—')).join('\n')
    : ''
  return (
    <section className="basic-info">
      <div className="basic-heading">
        <h3>{t('Basic Info')}</h3>
        <CopyButton name={t('Copy All')} text={all} all />
      </div>
      <dl>
        {rows.map(({ key, value, field }) => (
          <div key={key}>
            <dt>{field}</dt>
            <dd>
              <span>{value || '—'}</span>
              <CopyButton name={t('Copy {{field}}', { field })} text={value} />
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
