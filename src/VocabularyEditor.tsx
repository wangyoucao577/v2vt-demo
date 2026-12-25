import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen, ChevronDown } from 'lucide-react'
import { control } from './api.ts'
import type { Config, Engine } from './contract.ts'
import { loadVocabulary, saveVocabulary } from './vocabulary-store.ts'
import { normalizeDraft, type VocabularyDraft, type VocabularyField } from './vocabulary.ts'

const fields = {
  keywords: {
    label: 'Recognition keywords',
    hint: 'One word or phrase per line',
    example: 'WebRTC\nGitHub Actions',
  },
  terms: {
    label: 'Translation terms',
    hint: 'One source=translation per line',
    example: 'Agent=智能体\nChannel=频道',
  },
  context: {
    label: 'Context',
    hint: 'Describe the topic to guide translation.',
    example: 'A discussion about real-time audio.',
  },
}
async function currentAccount(scope: string) {
  if (scope === 'local') return true
  const config = await control<Config>('config', '')
  return config.vocabularyScope === scope
}

type Props = { scope: string; engine: Engine; locked: boolean }

export function VocabularyEditor({ scope, engine, locked }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<VocabularyDraft>()
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [line, setLine] = useState<number>()
  const [verified, setVerified] = useState(false)
  const visible: VocabularyField[] = engine === 'stt' ? ['keywords'] : ['keywords', 'terms', 'context']
  useEffect(() => {
    if (!open) return
    let revision = 0
    const refresh = async () => {
      const current = ++revision
      setVerified(false)
      if (document.hidden) return
      try {
        const ok = await currentAccount(scope)
        if (current !== revision) return
        if (!ok) {
          setDraft(undefined)
          setStatus('Account changed. Reload to continue.')
          return
        }
        const saved = await loadVocabulary(scope)
        if (current !== revision) return
        setDraft((previous) => previous ?? saved)
        setVerified(true)
      } catch {
        if (current === revision) setStatus('Could not load vocabulary. Reopen to retry.')
      }
    }
    void refresh()
    document.addEventListener('visibilitychange', refresh)
    return () => {
      revision++
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [scope, open])

  function edit(key: VocabularyField, text: string, enabled: boolean) {
    if (!draft || busy || locked) return
    setDraft({ ...draft, [key]: { text, enabled } })
    setLine(undefined)
    setStatus('Unsaved changes')
  }

  async function save() {
    if (!draft || busy || locked) return
    const result = normalizeDraft(draft, engine)
    if (!result.fields) {
      setLine(result.errorLine)
      return
    }
    setBusy(true)
    try {
      if (!(await currentAccount(scope))) {
        setVerified(false)
        setDraft(undefined)
        setStatus('Account changed. Reload to continue.')
        return
      }
      const saved = await saveVocabulary(scope, result.fields, engine)
      setDraft(saved)
      setStatus('Saved')
      setLine(undefined)
    } catch {
      setStatus('Storage unavailable')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="vocabulary">
      <button
        className="vocabulary-toggle"
        aria-expanded={open}
        onClick={() => {
          setVerified(false)
          setOpen(!open)
        }}
      >
        <BookOpen size={16} />
        {t(engine === 'stt' ? 'Keywords' : 'Keywords, terms and context')}
        <ChevronDown size={16} />
      </button>
      {open && (
        <>
          <p className="vocabulary-note">
            {t(
              'Saved for this account in this browser. Enabled entries are sent to Agora when you start a new translation.',
            )}
          </p>
          {locked && <p>{t('Finish the current session to edit.')}</p>}
          {verified &&
            draft &&
            visible.map((key) => {
              const field = fields[key]
              const value = draft[key]
              return (
                <div className="vocabulary-field" key={key}>
                  <div>
                    <label htmlFor={'vocabulary-' + key}>{t(field.label)}</label>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={value.enabled}
                      aria-label={t(field.label)}
                      disabled={busy || locked}
                      onClick={() => edit(key, value.text, !value.enabled)}
                    >
                      <span />
                    </button>
                  </div>
                  <textarea
                    id={'vocabulary-' + key}
                    rows={key === 'context' ? 3 : 4}
                    autoComplete="off"
                    spellCheck={false}
                    dir="auto"
                    value={value.text}
                    disabled={busy || locked}
                    placeholder={key === 'context' ? t(field.example) : field.example}
                    onChange={(e) => edit(key, e.target.value, value.enabled || !value.text.trim())}
                  />
                  <div>
                    <small>{t(field.hint)}</small>
                    <button
                      type="button"
                      disabled={busy || locked || !value.text}
                      onClick={() => edit(key, '', false)}
                    >
                      {t('Clear')}
                    </button>
                  </div>
                </div>
              )
            })}
          {line && engine === 'v2vt' && (
            <p role="alert" className="warning">
              {t('Check line {{line}}. Use source=translation and one translation per source.', {
                line,
              })}
            </p>
          )}
          <div className="vocabulary-save">
            <small role="status">{status && status !== 'Saved' && t(status)}</small>
            <button
              className="primary"
              disabled={busy || locked || !verified || !draft || status === 'Saved'}
              onClick={save}
            >
              {t(status === 'Saved' ? 'Saved' : 'Save')}
            </button>
          </div>
        </>
      )}
    </section>
  )
}
