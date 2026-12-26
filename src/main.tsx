import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  ArrowLeft,
  Check,
  ChevronDown,
  Columns2,
  Copy,
  Download,
  Globe,
  Menu,
  MessageSquareText,
  Mic,
  PanelLeftClose,
  PanelLeftOpen,
  Pilcrow,
  RotateCw,
  Rows2,
  Rows3,
  SlidersHorizontal,
  Square,
  Sun,
  SunDim,
  TextAlignStart,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react'
import { Session } from './session.ts'
import { gapLabel } from './connections.ts'
import { readRun, type Summary } from './storage.ts'
import { clock, locale, language, localText as txt, preference, remember } from './i18n.ts'
import { inputStatus, type Row } from './core.ts'
import { captionSize, captionSizes, InterfaceScale, useInterfaceScale } from './TextSize.tsx'
import { Sidebar } from './Sidebar.tsx'
import { VocabularyEditor } from './VocabularyEditor.tsx'
import { Direction } from './Direction.tsx'
import { languageLabel } from './languages.ts'
import { Reader } from './Reader.tsx'
import type { CaptionGrouping } from './paragraphs.ts'
import { RecordActions, RecordDialog, type RecordAction } from './RecordActions.tsx'
import { BasicInfo } from './BasicInfo.tsx'
import { JoinResponsePanel, StartRequest } from './StartRequest.tsx'
import { displayValue, groups, label, report } from './diagnostics.ts'
import markUrl from './tingyi.svg?url'
import './style.css'

const s = new Session()
const lang = (key: string) => languageLabel(key, locale() === 'zh-CN')
const sortRows = (rows: Row[]) =>
  rows.sort((a, b) => (a.segment ?? 0) - (b.segment ?? 0) || a.order - b.order)
const dt = (n: number) =>
  new Date(n).toLocaleString(locale(), {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
const duration = (r: Summary) => clock(r.elapsed ?? ((r.ended ?? r.started) - r.started) / 1000)

type Panel = 'menu' | 'settings' | 'diagnostics' | null
function Mark() {
  return <img className="mark" src={markUrl} alt="" draggable={false} />
}
function Logo() {
  return (
    <div className="logo">
      <Mark />
      TingYi
    </div>
  )
}
function IconButton({
  icon,
  title,
  action,
}: {
  icon: React.ReactNode
  title: string
  action: () => void
}) {
  return (
    <button className="icon" aria-label={txt(title)} title={txt(title)} onClick={action}>
      {icon}
    </button>
  )
}
function Locale() {
  const { t } = useTranslation()
  return (
    <label className="locale">
      <Globe />
      <span>{locale() === 'en-US' ? 'English' : '简体中文'}</span>
      <ChevronDown size={16} />
      <select
        aria-label={t('Interface language')}
        value={locale()}
        onChange={(e) => language(e.currentTarget.value)}
      >
        <option value="en-US">English</option>
        <option value="zh-CN">简体中文</option>
      </select>
    </label>
  )
}
function Nav({
  view,
  onOpen,
  onAction,
  onHide,
  panel,
}: {
  view?: Summary
  onOpen: (id?: string) => void
  onAction: (action: RecordAction) => void
  onHide: () => void
  panel: (n: Panel) => void
}) {
  const { t } = useTranslation()
  const [checkingHistory, setCheckingHistory] = useState(false)
  const confirmClear = async () => {
    setCheckingHistory(true)
    const history = await s.refresh()
    setCheckingHistory(false)
    if (history && s.hasHistory && !s.historyBusy) onAction({ kind: 'clear', history })
  }
  return (
    <nav aria-label={t('History')}>
      <div className="brand">
        <Logo />
        <button className="dismiss icon" aria-label={t('Close')} onClick={() => panel(null)}>
          <X />
        </button>
        <button
          className="sidebar-hide icon"
          aria-label={t('Hide sidebar')}
          title={t('Hide sidebar')}
          onClick={onHide}
        >
          <PanelLeftClose />
        </button>
      </div>
      <button className={'current ' + (!view ? 'selected' : '')} onClick={() => onOpen()}>
        <MessageSquareText />
        {t('Live translation')}
        {s.active && <i className="dot on" />}
      </button>
      <div className="history-label">
        <b>{t('History')}</b>
        <button
          disabled={!s.hasHistory || s.historyBusy || checkingHistory}
          title={s.historyBusy ? t('Finish the current translation and save changes before clearing history.') : undefined}
          onClick={confirmClear}
        >
          {t('Clear all')}
        </button>
      </div>
      <div className="records">
        {!s.history.length && <p className="no-history">{t('No history on this device')}</p>}
        {s.history.map((r) => (
          <div key={r.id} className={'record-row' + (view?.id === r.id ? ' selected' : '')}>
            <button className="record" onClick={() => onOpen(r.id)}>
              <span>
                <strong dir="auto" title={r.title}>
                  {r.title || dt(r.started)}
                </strong>
                {r.title && <small>{dt(r.started)}</small>}
                <small>
                  {lang(r.source)} → {lang(r.target ?? 'zh-CN')}
                </small>
                <small>
                  {duration(r)} · {r.engine === 'stt' ? 'STT' : 'V2VT'}
                  {r.gaps.length ? ' · ' + t(gapLabel(r.gapKinds?.at(-1))) : ''}
                  {r.stop === 'pending'
                    ? ' · ' + t('Stopping in background')
                    : !r.ended
                      ? ' · ' + t(r.interrupted ? 'Interrupted' : 'In progress')
                      : ''}
                </small>
              </span>
            </button>
            <RecordActions
              record={r}
              name={r.title || dt(r.started)}
              removable={s.canRemove(r)}
              onChoose={onAction}
            />
          </div>
        ))}
      </div>
      <div className="navbottom">
        <button className="nav-diagnostics" onClick={() => panel('diagnostics')}>
          <Activity />
          {t('Diagnostics')}
        </button>
        <button onClick={() => panel('settings')}>
          <SlidersHorizontal />
          {t('Settings')}
        </button>
      </div>
    </nav>
  )
}
function Toggle({ name, checked, set }: { name: string; checked: boolean; set: (a: boolean) => void }) {
  const { t } = useTranslation()
  return (
    <label className="toggle">
      <input
        aria-label={t(name)}
        type="checkbox"
        checked={checked}
        onChange={(e) => set(e.currentTarget.checked)}
      />
      <span />
      {t(name)}
    </label>
  )
}
const groupingOptions = {
  paragraphs: { label: 'Paragraphs', icon: Pilcrow },
  short: { label: 'Short groups', icon: TextAlignStart },
  sentences: { label: 'Sentences', icon: Rows3 },
} as const

function GroupingSelect({
  value,
  choose,
}: {
  value: CaptionGrouping
  choose: (mode: CaptionGrouping) => void
}) {
  const { t } = useTranslation()
  const { label, icon: Icon } = groupingOptions[value]
  return (
    <label className="grouping" title={t('Live caption grouping') + ' · ' + t(label)}>
      <Icon size={17} />
      <span>{t(label)}</span>
      <ChevronDown size={14} />
      <select
        aria-label={t('Live caption grouping')}
        value={value}
        onChange={(e) => choose(e.target.value as CaptionGrouping)}
      >
        {Object.entries(groupingOptions).map(([key, option]) => (
          <option key={key} value={key}>
            {t(option.label)}
          </option>
        ))}
      </select>
    </label>
  )
}

function CaptionLayout({
  bilingual,
  fits,
  columns,
  choose,
}: {
  bilingual: boolean
  fits: boolean
  columns: boolean
  choose: (columns: boolean) => void
}) {
  const { t } = useTranslation()
  const hint = !bilingual
    ? t('Turn on Original and Translation to change the layout.')
    : !fits
      ? t('Widen the caption area or reduce the caption size for side-by-side captions.')
      : ''
  return (
    <div className="caption-layout" role="group" aria-label={t('Bilingual layout')}>
      <button
        aria-label={t('Stacked')}
        title={!bilingual ? hint : t('Stacked')}
        aria-pressed={bilingual && !columns}
        disabled={!bilingual}
        onClick={() => choose(false)}
      >
        <Rows2 />
        <span>{t('Stacked')}</span>
      </button>
      <button
        aria-label={t('Side by side')}
        title={hint || t('Side by side')}
        aria-pressed={columns}
        disabled={!bilingual || !fits}
        onClick={() => choose(true)}
      >
        <Columns2 />
        <span>{t('Side by side')}</span>
      </button>
    </div>
  )
}
function inputName() {
  const device = s.input.facts.device
  return device === 'Route unavailable' ? txt(device) : device
}
function InputSelector() {
  const { t } = useTranslation()
  const list = s.devices.filter((d) => d.deviceId)
  const exact = list.find((d) => d.deviceId === s.device)
  const shown = inputName() || exact?.label || t('System default')
  const disabled =
    s.stopping ||
    s.switching ||
    (s.active && s.mode !== 'mic' && s.transport?.metrics.publication !== 'Published')
  return (
    <label className={'device ' + (disabled ? 'disabled' : '')} title={shown}>
      <Mic />
      <span>{shown}</span>
      <ChevronDown size={16} />
      <select
        value={exact ? s.device : ''}
        disabled={disabled}
        aria-label={t('Microphone')}
        onChange={(e) => void s.change(e.currentTarget.value)}
      >
        <option value="">{t('System default')}</option>
        {list.map((d, i) => (
          <option key={d.deviceId} value={d.deviceId}>
            {d.label || t('Input') + ' ' + (i + 1)}
          </option>
        ))}
      </select>
    </label>
  )
}
function Meter({ big = false }: { big?: boolean }) {
  const f = s.input.facts
  const { t } = useTranslation()
  const signal = s.active ? inputStatus(f, performance.now()) : 'Microphone off'
  const count = big ? 40 : 12
  const level = Math.min(1, Math.sqrt(f.level) * 2.4)
  return (
    <div className={'meter ' + (big ? 'big' : '')} title={txt(signal)}>
      <div
        role="meter"
        aria-label={t('Microphone')}
        aria-valuenow={Math.round(level * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        {Array.from({ length: count }, (_, i) => (
          <i key={i} className={i < count * level ? 'filled' : ''} />
        ))}
      </div>
      <b>{txt(signal)}</b>
    </div>
  )
}
function Diagnostics() {
  const { t } = useTranslation()
  const [result, setResult] = useState('')
  const data: Record<string, string | number> = s.stats
  const stt = s.engine === 'stt'
  const sections = stt ? groups.map((group) => group[0] === 'RTM'
    ? ['RTC DataStream', 'messages', 'lastCaptionAt', 'invalid', 'filtered', 'filter']
    : group) : groups
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(report(s))
      setResult('Copied')
    } catch {
      setResult('Copy failed. Download instead.')
    }
  }
  const download = () => {
    const link = document.createElement('a')
    const url = URL.createObjectURL(new Blob([report(s)], { type: 'application/json' }))
    link.href = url
    link.download = 'TingYi-diagnostics-' + Date.now() + '.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return (
    <>
      <BasicInfo stats={data} stt={stt} local={s.configPending || s.config.local} />
      <p className="sub">{t('Reports omit text, device names, IDs and credentials.')}</p>
      <div className="group">
        <button onClick={copy}>
          <Copy />
          {t('Copy report')}
        </button>
        <button onClick={download}>
          <Download />
          {t('Download report')}
        </button>
      </div>
      {result && <p role="status">{t(result)}</p>}
      <StartRequest body={s.startRequest} url={s.startUrl} engine={s.summary?.engine ?? s.engine} />
      <JoinResponsePanel response={s.joinResponse} />
      <div className="diag">
        <p>
          {new Date().toLocaleString(locale())}
          <br />
          {navigator.userAgent}
          <br />
          TingYi {__VERSION__} · RTC 4.24.10{!stt && ' · RTM 2.3.0'}
          <br />
          {t('Translation engine')} · {stt ? 'Agora STT' : 'Agora V2VT'}
        </p>
        <p>
          {t('Network')} · {t(navigator.onLine ? 'Online' : 'Offline')}
          <br />
          {txt(s.phase)} {txt(s.error || s.connectionWarning || s.startIssue || s.note)}
        </p>
        {sections.map(([name, ...keys]) => (
          <section key={name}>
            <h3>{txt(name)}</h3>
            {name === 'Input and capture' && (
              <>
                <p>{inputName() || t('Microphone off')}</p>
                <Meter big />
              </>
            )}
            <dl>
              {keys.map((k) => (
                <div key={k}>
                  <dt>{label(k, locale() === 'zh-CN')}</dt>
                  <dd>{displayValue(k, data[k])}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        <h3>{t('Recent events')}</h3>
        {!s.events.length && <p>{t('No events yet')}</p>}
        {s.events.slice(0, 15).map((v, i) => (
          <p key={i}>
            {new Date(v.time).toLocaleTimeString(locale())} · {txt(v.text)}
          </p>
        ))}
      </div>
    </>
  )
}
function App() {
  useSyncExternalStore(s.subscribe, s.snapshot)
  const { t, i18n } = useTranslation()
  const [panel, setPanel] = useState<Panel>(null)
  const [sidebarHidden, setSidebarHidden] = useState(() => preference('sidebarHidden') === '1')
  const toggleSidebar = () => {
    setSidebarHidden(!sidebarHidden)
    remember('sidebarHidden', sidebarHidden ? '0' : '1')
    requestAnimationFrame(() => {
      document.querySelector<HTMLButtonElement>(sidebarHidden ? '.rail .sidebar-hide' : '.sidebar-show')?.focus()
    })
  }
  const [action, setAction] = useState<RecordAction>()
  const [view, setView] = useState<{ run: Summary; rows: Row[] }>()
  const appearance = useInterfaceScale()
  const [size, setSize] = useState(() => captionSize(Number(preference('size', '0'))).id)
  const [original, setOriginal] = useState(preference('original', '1') === '1')
  const [translation, setTranslation] = useState(preference('translation') !== '0' || !original)
  const [grouping, setGrouping] = useState<CaptionGrouping>(() => {
    const saved = preference('captionGrouping')
    return saved === 'short' || saved === 'sentences' ? saved : 'paragraphs'
  })
  const [preferColumns, setPreferColumns] = useState(() => preference('captionLayout') === 'columns')
  const [columnsFit, setColumnsFit] = useState(false)
  const columns = preferColumns && columnsFit && original && translation
  const [panelError, setPanelError] = useState('')
  const [signingOut, setSigningOut] = useState(false)
  const signOut = async () => {
    setSigningOut(true)
    try {
      const res = await fetch('/auth/logout', {
        method: 'POST',
        headers: { 'X-TingYi': '1' },
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      })
      if (res.status !== 204) throw Error()
      location.replace('/')
    } catch {
      setSigningOut(false)
      setPanelError('Could not sign out. Try again.')
    }
  }
  const section = useRef<HTMLDivElement>(null)
  const changePanel = (p: Panel) => {
    setPanel(p)
    setPanelError('')
  }
  const request = useRef(0)
  const viewer = view && (s.history.find((r) => r.id === view.run.id) ?? view.run)
  const test = s.active && s.mode === 'mic'
  const live = s.active && s.mode === 'live'
  const locked = s.active || s.stopping || s.busy
  const activeSummary = viewer ?? s.summary
  const showHistory = !!viewer
  const rows = useMemo(
    () => (view ? view.rows : sortRows(Array.from(s.rows.values()))),
    [view, s.changes],
  )
  // Keep live paragraph boundaries while the reader temporarily shows history.
  const paragraphLinks = useMemo(
    () => ({ paragraphs: new Map<string, string | null>(), short: new Map<string, string | null>() }),
    [s.summary?.id],
  )
  const displayOriginal = original
  const open = async (id?: string) => {
    const intent = ++request.current
    changePanel(null)
    if (!id || (s.active && s.summary?.id === id)) {
      setView(undefined)
      return
    }
    try {
      const { run, rows } = await readRun(id)
      if (!run) throw Error()
      if (intent === request.current) setView({ run, rows: sortRows(rows) })
    } catch {
      setPanelError('Unable to load this record')
    }
  }
  const begin = (mode: 'live' | 'mic' | 'link', id?: string) => {
    if (!original && !translation && mode === 'live') {
      setTranslation(true)
      remember('translation', '1')
    }
    void open()
    void s.begin(mode, id)
  }
  const switchDisplay = (field: 'original' | 'translation', value: boolean) => {
    if (field === 'original') setOriginal(value)
    else setTranslation(value)
    remember(field, value ? '1' : '0')
  }
  useEffect(() => {
    void s.init()
  }, [])
  useEffect(() => {
    document.documentElement.lang = locale()
    document.title = t('Live translation') + ' · TingYi'
  }, [i18n.language])
  useEffect(() => {
    if (viewer && !s.history.some((x) => x.id === viewer.id)) setView(undefined)
  }, [s.history, viewer])
  useEffect(() => {
    if (!panel) return
    const before = document.activeElement as HTMLElement
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') changePanel(null)
      if (e.key === 'Tab') {
        const controls = section.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled),select:not(:disabled),textarea:not(:disabled)',
        )
        if (!controls?.length) return
        const first = controls[0],
          last = controls[controls.length - 1]
        if (
          e.shiftKey &&
          (document.activeElement === section.current || document.activeElement === first)
        ) {
          last.focus()
          e.preventDefault()
        } else if (!e.shiftKey && document.activeElement === last) {
          first.focus()
          e.preventDefault()
        }
      }
    }
    window.addEventListener('keydown', esc)
    section.current?.focus()
    return () => {
      window.removeEventListener('keydown', esc)
      before?.focus()
    }
  }, [panel])
  const status = txt(s.phase)
  const startAlert = !s.failed && !s.error && !s.connectionWarning && !!s.startIssue
  const issue = s.failed
    ? t('Text is not saved. Keep this tab open.')
    : txt(s.error || s.connectionWarning || s.startIssue || s.note || (!panel ? panelError : ''))
  const available = s.config.enabled && s.validPair
  const settingsButton = (
    <IconButton title="Settings" icon={<SlidersHorizontal />} action={() => changePanel('settings')} />
  )
  const historyDisabled = s.active || s.stopping || s.failed || !!s.store.unsaved
  const recordCanResume = viewer && (viewer.interrupted || !viewer.ended) && viewer.stop !== 'pending'
  const showEnd = s.interrupted && !s.pendingStop && !locked
  const sidebar = (
    <Nav
      view={viewer}
      panel={changePanel}
      onOpen={(id) => void open(id)}
      onAction={setAction}
      onHide={toggleSidebar}
    />
  )
  const startButton = (
    <button
      className="primary"
      disabled={s.configPending || s.busy || s.stopping || s.failed || !!s.store.unsaved}
      onClick={() => (available ? begin('live') : changePanel('settings'))}
    >
      <Mic />
      {t('Start Translation')}
    </button>
  )
  return (
    <>
      <Sidebar hidden={sidebarHidden} inert={!!panel}>
        {sidebar}
      </Sidebar>
      <div className="workspace" inert={!!panel}>
        <header>
          <div className="mobile-top">
            <IconButton title="Open menu" icon={<Menu />} action={() => changePanel('menu')} />
            <Logo />
            {settingsButton}
          </div>
          <div className="toolbar">
            <button aria-label={t('Open menu')} className="menu icon" onClick={() => changePanel('menu')}>
              <Mark />
              <Menu />
            </button>
            {sidebarHidden && (
              <button
                className="sidebar-show icon"
                aria-label={t('Show sidebar')}
                title={t('Show sidebar')}
                aria-controls="history-sidebar"
                onClick={toggleSidebar}
              >
                <Mark />
                <PanelLeftOpen />
              </button>
            )}
            <Direction
              source={viewer?.source ?? s.source}
              target={viewer?.target ?? s.target}
              locked={s.configPending || locked || showHistory || s.interrupted}
              onChange={(source, target) => s.setDirection(source, target)}
            />
            <div className="display">
              <Toggle
                name="Original"
                checked={displayOriginal}
                set={(v) => switchDisplay('original', v)}
              />
              <Toggle
                name="Translation"
                checked={translation}
                set={(v) => switchDisplay('translation', v)}
              />
              <CaptionLayout
                bilingual={original && translation}
                fits={columnsFit}
                columns={columns}
                choose={(next) => {
                  setPreferColumns(next)
                  remember('captionLayout', next ? 'columns' : 'stacked')
                }}
              />
              {!showHistory && (
                <GroupingSelect
                  value={grouping}
                  choose={(mode) => {
                    setGrouping(mode)
                    remember('captionGrouping', mode)
                  }}
                />
              )}
              <label className="size" title={t('Text size')}>
                Aa <ChevronDown size={15} />
                <select
                  aria-label={t('Text size')}
                  value={size}
                  onChange={(e) => {
                    setSize(+e.target.value)
                    remember('size', e.target.value)
                  }}
                >
                  {captionSizes.map(({ id, label, percent }) => (
                    <option value={id} key={id}>
                      {t(label)} · {percent}%
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="toolbar-diagnostics"
                aria-label={t('Diagnostics')}
                title={t('Diagnostics')}
                onClick={() => changePanel('diagnostics')}
              >
                <Activity />
                <span>{t('Diagnostics')}</span>
              </button>
            </div>
          </div>
        </header>
        {viewer && (
          <div className="history-top">
            <button onClick={() => void open()}>
              <ArrowLeft />
              {t(live ? 'Back to live' : 'Back')}
            </button>
            <div>
              <b dir="auto" title={viewer.title}>
                {viewer.title || dt(viewer.started)} · {duration(viewer)}
              </b>
              <small>
                {viewer.title && dt(viewer.started) + ' – '}
                {viewer.ended ? dt(viewer.ended) : t('Interrupted')}
              </small>
            </div>
            {s.canRemove(viewer) && (
              <IconButton
                title="Delete record"
                icon={<Trash2 />}
                action={() => setAction({ kind: 'delete', record: viewer })}
              />
            )}
          </div>
        )}
        <Reader
          key={viewer?.id ? 'review-' + viewer.id : (s.summary?.id ?? 'new')}
          live={live && !view}
          grouping={grouping}
          paragraphLinks={grouping === 'sentences' ? undefined : paragraphLinks[grouping]}
          list={test && !view ? [] : rows}
          original={displayOriginal}
          translation={translation}
          columns={columns}
          onColumnsFit={setColumnsFit}
          size={size}
          record={activeSummary}
        >
          <div className="empty">
            {test && !view ? (
              <>
                <div className="hero">
                  <Mic />
                </div>
                <h1>{t('Local microphone test')}</h1>
                <Meter big />
                <p>{t('Speak to check the meter. No audio leaves this device.')}</p>
                {available && !s.interrupted && (
                  <button
                    className="link"
                    onClick={async () => {
                      await s.stop()
                      begin('live')
                    }}
                  >
                    {t('Start Translation')}
                  </button>
                )}
              </>
            ) : !original && !translation ? (
              <>
                <div className="hero">
                  <MessageSquareText />
                </div>
                <h1>{t('Captions hidden')}</h1>
                <p>
                  {live && !issue
                    ? t('Listening and saving text on this device.')
                    : t('Hidden captions are still saved.')}
                </p>
                <button className="link" onClick={() => switchDisplay('translation', true)}>
                  {t('Show translation')}
                </button>
              </>
            ) : viewer || s.active || s.stopping || s.interrupted || (activeSummary && s.phase !== 'Ready') ? (
              <>
                <div className="hero">
                  <Mark />
                </div>
                <h1>{viewer ? t('No captions received') : status}</h1>
                {live && <p>{t('Captions will appear here.')}</p>}
              </>
            ) : (
              <>
                <div className="hero">
                  <Mark />
                </div>
                <h1>{t('Ready to translate')}</h1>
                <p>
                  {s.configPending
                    ? t('Preparing…')
                    : s.config.enabled
                      ? t('Allow microphone access when prompted.')
                      : t('Translation is not configured. You can still test the microphone.')}
                </p>
                <button className="link" disabled={s.busy} onClick={() => begin('mic')}>
                  {t('Test microphone')}
                </button>
              </>
            )}
          </div>
        </Reader>
        {issue && (
          <aside role="alert" className={startAlert ? 'start-alert' : undefined}>
            <TriangleAlert />
            <span>{issue}</span>
            {s.failed ? (
              <button onClick={() => void s.retrySave()}>{t('Retry saving')}</button>
            ) : startAlert ? (
              <div>
                <button disabled={locked || !available || !!s.store.unsaved} onClick={() => begin('live')}>
                  {t('Try again')}
                </button>
                <IconButton title="Dismiss" icon={<X />} action={() => s.dismissStartIssue()} />
              </div>
            ) : s.active && s.input.track && !s.connectionWarning ? (
              <button disabled={s.switching} onClick={() => void s.change(s.device)}>
                {t('Restart input')}
              </button>
            ) : (
              <button onClick={() => changePanel('diagnostics')}>{t('Details')}</button>
            )}
          </aside>
        )}
        <footer className={sidebarHidden ? 'sidebar-collapsed' : undefined}>
          {settingsButton}
          <section className="run-state">
            <div>
              <i className={'dot ' + (s.input.track?.readyState === 'live' ? 'on' : '')} />
              <b className="status" role="status">
                {s.phase === 'Ready' ? t('Microphone off') : status}
              </b>
              {(locked || (s.elapsed > 0 && s.phase !== 'Ready')) && <time>{clock(s.elapsed)}</time>}
            </div>
            {s.failed ? (
              <small>{t('Not saved')}</small>
            ) : (test || (!live && !s.summary)) && (
              <small>{t('No audio saved')}</small>
            )}
          </section>
          <div className="mic">
            <InputSelector />
            {s.active && <Meter />}
          </div>
          {s.active && (
            <div className="wake" title={t(s.awake ? 'Screen awake' : 'Screen may lock')}>
              {s.awake ? <Sun /> : <SunDim />}
              <span>{t(s.awake ? 'Screen awake' : 'Screen may lock')}</span>
            </div>
          )}
          <div className="actions">
            {locked && !s.busy ? (
              <>
                <button className="stop" disabled={s.stopping} onClick={() => void s.stop()}>
                  <Square size={14} fill="currentColor" />
                  {t(
                    s.stopping
                      ? 'Stopping…'
                      : test || s.mode === 'link'
                        ? 'End test'
                        : 'Stop Translation',
                  )}
                </button>
              </>
            ) : viewer ? (
              <>
                {recordCanResume && (
                  <button
                    className="primary"
                    disabled={historyDisabled || !available}
                    onClick={() => begin('live', viewer.id)}
                  >
                    <Mic />
                    {t('Resume translation')}
                  </button>
                )}
                {!recordCanResume && (
                  <button onClick={() => void open()}>
                    <ArrowLeft />
                    {t('Back')}
                  </button>
                )}
              </>
            ) : showEnd ? (
              <>
                <button onClick={() => void s.retryStop()}>{t('End')}</button>
                <button
                  className="primary"
                  disabled={!available}
                  onClick={() => begin('live', s.summary?.id)}
                >
                  <Mic />
                  {t('Resume translation')}
                </button>
              </>
            ) : (
              startButton
            )}
          </div>
        </footer>
        {s.config.local && (
          <div hidden>
            {Object.entries(s.stats).map(([key, val]) => (
              <span key={key} data-stat={key}>
                {val}
              </span>
            ))}
          </div>
        )}
      </div>
      {panel && (
        <div
          className={'overlay ' + panel}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) changePanel(null)
          }}
        >
          <div
            className="panel"
            role="dialog"
            aria-modal="true"
            aria-label={t(panel === 'menu' ? 'History' : panel === 'settings' ? 'Settings' : 'Diagnostics')}
            tabIndex={-1}
            ref={section}
          >
            {panel === 'menu' ? (
              <>
                {sidebar}
                {s.active && (
                  <div className="panel-stop">
                    <button
                      className="stop"
                      onClick={() => {
                        changePanel(null)
                        void s.stop()
                      }}
                    >
                      {t(live ? 'Stop Translation' : 'End test')}
                    </button>
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="panel-title">
                  <h2>{t(panel === 'settings' ? 'Settings' : 'Diagnostics')}</h2>
                  <IconButton title="Close" icon={<X />} action={() => changePanel(null)} />
                </div>
                <div className="panel-body">
                  {panel === 'diagnostics' ? (
                    <Diagnostics />
                  ) : (
                    <>
                      <section>
                        <h3>{t('Interface language')}</h3>
                        <Locale />
                      </section>
                      <InterfaceScale {...appearance} />
                      <section>
                        <h3 id="engine-label">{t('Translation engine')}</h3>
                        <div className="engine-options" role="group" aria-labelledby="engine-label">
                          {(['v2vt', 'stt'] as const).map((engine) => (
                            <button
                              key={engine}
                              aria-pressed={s.engine === engine}
                              disabled={s.engineLocked || (engine === 'stt' && !s.sttAvailable)}
                              onClick={() => s.selectEngine(engine)}
                            >
                              {s.engine === engine && <Check size={16} />}
                              {engine === 'stt' ? 'Agora STT' : 'Agora V2VT'}
                            </button>
                          ))}
                        </div>
                        <p className="engine-note">
                          {t(s.engineLocked ? 'Switch engines when idle.' :
                            !s.sttAvailable ? 'STT is unavailable.' :
                            'Some language combinations may be unavailable on the selected engine.')}
                        </p>
                      </section>
                      {s.vocabularyScope && (
                        <VocabularyEditor
                          key={s.vocabularyScope}
                          scope={s.vocabularyScope}
                          engine={s.engine}
                          locked={s.engineLocked}
                        />
                      )}
                      <section>
                        <h3>{t('Microphone')}</h3>
                        <InputSelector />
                        {!s.devices.some((d) => d.label) && (
                          <p>{t('Allow microphone access to see the available inputs.')}</p>
                        )}
                        <div className="group">
                          <button onClick={() => void s.list()}>
                            <RotateCw />
                            {t('Refresh devices')}
                          </button>
                          {s.active ? (
                            <button
                              onClick={() => {
                                void s.change(s.device)
                                changePanel(null)
                              }}
                            >
                              {t('Restart input')}
                            </button>
                          ) : (
                            <button disabled={s.busy} onClick={() => begin('mic')}>{t('Test microphone')}</button>
                          )}
                        </div>
                      </section>
                      <section>
                        <h3>{t('Service connection')}</h3>
                        <p>
                          {s.checked
                            ? txt(s.checked)
                            : s.config.enabled
                              ? t('Configured')
                              : s.config.configured
                                ? t('Translation is disabled for this preview.')
                                : t('Translation is not configured. You can still test the microphone.')}
                        </p>
                        <div className="group">
                          <button disabled={s.checked === 'Checking…'} onClick={() => void s.checkConfig()}>
                            <RotateCw />
                            {t('Check connection')}
                          </button>
                          <button onClick={() => changePanel('diagnostics')}>
                            <Activity />
                            {t('Diagnostics')}
                          </button>
                        </div>
                        <div className="group">
                          <button
                            disabled={locked || s.sdkCheck === 'Checking…'}
                            onClick={() => void s.checkSDK()}
                          >
                            {t('Check SDKs')}
                          </button>
                          {s.config.local && s.config.configured && (
                            <button disabled={locked} onClick={() => begin('link')}>
                              {t(s.engine === 'stt' ? 'Check RTC' : 'Check RTC + RTM')}
                            </button>
                          )}
                        </div>
                        {s.sdkCheck && <p role="status">{txt(s.sdkCheck)}</p>}
                      </section>
                      <section>
                        <h3>{t('Privacy')}</h3>
                        <p>
                          {t('Audio goes directly to Agora during translation. No recording is saved.')}
                        </p>
                        <p>
                          {t(
                            'Bilingual text stays in this browser. Clearing site data removes your history.',
                          )}
                        </p>
                        {s.config.github && (
                          <div className="group">
                            <button
                              onClick={signOut}
                              disabled={signingOut || locked || historyDisabled}
                            >
                              {t('Sign out')}
                            </button>
                          </div>
                        )}
                      </section>
                    </>
                  )}
                  {panelError && <p className="warning">{txt(panelError)}</p>}
                </div>
                {s.active && (
                  <div className="panel-stop">
                    <button
                      className="stop"
                      onClick={() => {
                        changePanel(null)
                        void s.stop()
                      }}
                    >
                      <Square size={14} fill="currentColor" />
                      {t(live ? 'Stop Translation' : 'End test')}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
      {action && (
        <RecordDialog
          action={action}
          date={action.kind === 'clear' ? '' : dt(action.record.started)}
          onSave={(name) => action.kind === 'rename' ? s.rename(action.record, name) : s.remove(action)}
          onClose={() => setAction(undefined)}
        />
      )}
    </>
  )
}
createRoot(document.querySelector('#root')!).render(<App />)
