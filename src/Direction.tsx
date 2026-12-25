import React, { useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeftRight, Check, ChevronDown, Search, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { locale, preference, remember } from './i18n.ts'
import { languageCodes, languageLabel, matchesLanguage, validDirection } from './languages.ts'

type Side = 'source' | 'target'
const common = ['en-US', 'zh-CN', 'ja-JP', 'ko-KR', 'zh-TW', 'zh-HK', 'en-GB', 'fr-FR', 'de-DE', 'es-ES']
const recent = () =>
  preference('recentLanguages')
    .split(',')
    .filter((code) => languageCodes.includes(code))
const label = (code: string) => languageLabel(code, locale() === 'zh-CN')

function LanguagePicker({
  side,
  source,
  target,
  select,
  close,
}: {
  side: Side
  source: string
  target: string
  select: (code: string) => void
  close: () => void
}) {
  const { t } = useTranslation()
  const dialog = useRef<HTMLDialogElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const title = t(side === 'source' ? 'Source language' : 'Target language')
  const value = side === 'source' ? source : target
  const taken = new Set<string>()
  const groups: [string, string[]][] = []
  function group(name: string, choices: string[]) {
    const codes = choices.filter((code) => {
      if (taken.has(code) || !matchesLanguage(code, query)) return false
      taken.add(code)
      return true
    })
    if (codes.length) groups.push([name, codes])
  }
  if (side === 'source') group('', ['auto'])
  group('Recently used', recent())
  group('Common languages', common)
  group(
    'All languages',
    [...languageCodes].sort((a, b) => label(a).localeCompare(label(b), locale())),
  )

  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    search.current?.focus()
    return () => el.close()
  }, [])
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0
  }, [query])

  return (
    <dialog
      className="language-picker"
      ref={dialog}
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape') {
          e.preventDefault()
          close()
          return
        }
        if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return
        const items = Array.from(list.current!.querySelectorAll<HTMLButtonElement>('button:enabled'))
        if (!items.length) return
        if (e.key === 'ArrowUp' && document.activeElement === search.current) {
          e.preventDefault()
          items.at(-1)?.focus()
          return
        }
        const index = items.indexOf(document.activeElement as HTMLButtonElement)
        if (e.key === 'Enter') {
          if (document.activeElement === search.current) {
            e.preventDefault()
            items[0].click()
          }
          return
        }
        e.preventDefault()
        if (e.key === 'ArrowUp' && index === 0) search.current?.focus()
        else items[(index + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus()
      }}
    >
      <div className="language-sheet">
        <div className="panel-title">
          <h2>{title}</h2>
          <button className="icon" aria-label={t('Close')} onClick={close}>
            <X />
          </button>
        </div>
        <label className="language-search">
          <Search size={16} />
          <input
            ref={search}
            type="search"
            autoComplete="off"
            spellCheck={false}
            aria-label={t('Search by language or code')}
            placeholder={t('Search by language or code')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="language-list" ref={list}>
          {!groups.length && <p role="status">{t('No matching languages')}</p>}
          {groups.map(([name, codes]) => (
            <div key={name}>
              {name && <h3>{t(name)}</h3>}
              {codes.map((code) => (
                <button
                  key={code}
                  type="button"
                  value={code}
                  aria-pressed={code === value}
                  disabled={side === 'target' && code === source}
                  onClick={() => select(code)}
                >
                  <span>{label(code)}</span>
                  {code !== 'auto' && <small>{code}</small>}
                  {code === value && <Check size={16} />}
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>
    </dialog>
  )
}

export function Direction({
  source,
  target,
  locked,
  onChange,
}: {
  source: string
  target: string
  locked: boolean
  onChange: (source: string, target: string) => void
}) {
  const { t } = useTranslation()
  const [side, setSide] = useState<Side>()
  const select = (code: string) => {
    const next = side === 'source' ? code : source
    let other = side === 'target' ? code : target
    if (next === other)
      other = validDirection(next, source) ? source : next === 'zh-CN' ? 'en-US' : 'zh-CN'
    if (code !== 'auto')
      remember('recentLanguages', [code, ...recent().filter((v) => v !== code)].slice(0, 5).join(','))
    onChange(next, other)
    setSide(undefined)
  }
  function field(key: Side, code: string) {
    return (
      <button
        className="lang"
        value={code}
        disabled={locked}
        title={locked ? t('Change translation languages after stopping.') : label(code)}
        aria-label={t(key === 'source' ? 'Source language' : 'Target language')}
        aria-haspopup="dialog"
        onClick={() => setSide(key)}
      >
        <span>{label(code)}</span>
        {!locked && <ChevronDown size={17} />}
      </button>
    )
  }
  return (
    <div className="direction">
      {field('source', source)}
      <button
        className="swap"
        aria-label={t('Swap languages')}
        title={t(source === 'auto' ? 'Choose a specific source language to swap.' : 'Swap languages')}
        disabled={locked || !validDirection(target, source)}
        onClick={() => onChange(target, source)}
      >
        <ArrowLeftRight />
      </button>
      {field('target', target)}
      {side && !locked && (
        <LanguagePicker
          side={side}
          source={source}
          target={target}
          select={select}
          close={() => setSide(undefined)}
        />
      )}
    </div>
  )
}
