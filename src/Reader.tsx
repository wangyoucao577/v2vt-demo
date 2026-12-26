import React, { memo, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, TriangleAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { captionSize } from './TextSize.tsx'
import { clock, locale } from './i18n.ts'
import { gapLabel, type GapKind } from './connections.ts'
import type { Summary } from './storage.ts'
import type { Row, Side } from './core.ts'
import { canAppend, rowTime, separator, type CaptionGrouping, type LineWidths } from './paragraphs.ts'

function captionText(rows: Row[], side: Side, minor: boolean, ended: boolean) {
  const parts: React.ReactNode[] = []
  const style = minor ? 'minor' : side
  let previous = ''
  for (const row of rows) {
    const caption = row[side]
    if (!caption) continue
    if (previous) parts.push(separator(previous, caption.text, caption.language))
    parts.push(
      <p
        key={row.id}
        dir="auto"
        lang={caption.language}
        data-side={side}
        data-row={row.order}
        data-segment={row.segment ?? 0}
        data-final={caption.final}
        className={rows.length === 1 ? style : undefined}
      >
        {caption.text}
        {!caption.final && !ended && <em />}
      </p>,
    )
    previous = caption.text
  }
  if (!parts.length) return null
  return rows.length === 1 ? (
    parts
  ) : (
    <div className={'joined ' + style} dir="auto">
      {parts}
    </div>
  )
}

const CaptionLine = memo(
  function CaptionLine({
    rows,
    original,
    translation,
    ended,
    elapsed,
  }: {
    rows: Row[]
    original: boolean
    translation: boolean
    ended: boolean
    elapsed: number
  }) {
    const { t } = useTranslation()
    const row = rows[0]
    const conflict = rows.some((part) => part.conflict)
    const incomplete = ended && (!row.original?.final || !row.translation?.final)
    const source = original && captionText(rows, 'original', translation, ended)
    const target = translation && captionText(rows, 'translation', false, ended)
    if (!source && !target && !incomplete) return null
    return (
      <article data-row={row.order} data-segment={row.segment ?? 0}>
        {ended && <time>{clock(elapsed / 1000)}</time>}
        <div>
          {source}
          {target}
          {(conflict || incomplete) && (
            <small className="warning">{t(conflict ? 'Conflicting versions' : 'Incomplete')}</small>
          )}
        </div>
      </article>
    )
  },
  (a, b) =>
    a.original === b.original &&
    a.translation === b.translation &&
    a.ended === b.ended &&
    a.elapsed === b.elapsed &&
    a.rows.length === b.rows.length &&
    a.rows.every((row, i) => row === b.rows[i]),
)
function Gap({ kind, at, until }: { kind?: GapKind; at: number; until?: number }) {
  const { t } = useTranslation()
  const format = (time: number) => new Date(time).toLocaleTimeString(locale())
  return (
    <div className={kind === 'resume' ? 'gap session-break' : 'gap'}>
      {kind !== 'resume' && <TriangleAlert size={16} />}
      {t(gapLabel(kind))} · {format(at)} – {until ? format(until) : '…'}
    </div>
  )
}

// Consume the space below the text before moving the reader again. A separate
// spacer keeps the real text height observable without a resize feedback loop.
function followParagraphs(view: HTMLElement, lines: HTMLElement, spacer: HTMLElement) {
  const height = view.clientHeight
  const overflow = lines.offsetHeight - height
  const last = lines.lastElementChild
  let space = 0
  if (last && overflow > 0) {
    const room = Math.round(height / 4)
    const remaining = Math.round(view.scrollTop) - overflow
    // The last paragraph may wrap or be taller than the whole reading area.
    const tail = lines.getBoundingClientRect().bottom - last.getBoundingClientRect().top
    const limit = Math.max(0, height - Math.ceil(tail))
    space = Math.min(limit, remaining < 0 ? room : Math.min(room, remaining))
  }
  spacer.style.height = space + 'px'
}

export function Reader({
  list,
  grouping,
  paragraphLinks,
  record,
  original,
  translation,
  columns,
  onColumnsFit,
  size,
  live,
  children,
}: {
  list: Row[]
  grouping: CaptionGrouping
  paragraphLinks?: Map<string, string | null>
  record?: Summary
  original: boolean
  translation: boolean
  columns: boolean
  onColumnsFit: (fits: boolean) => void
  size: number
  live: boolean
  children: React.ReactNode
}) {
  const { t } = useTranslation()
  const view = useRef<HTMLDivElement>(null)
  const lines = useRef<HTMLDivElement>(null)
  const spacer = useRef<HTMLDivElement>(null)
  const [follow, setFollow] = useState(live)
  const [widths, setWidths] = useState<LineWidths>({ original: 26, translation: 24 })
  const pos = useRef<{ top: number; row: HTMLElement; offset: number } | null>(null)
  const adjusted = useRef<number | null>(null)
  const previous = useRef(live)
  const userScroll = useRef(0)
  const intent = () => {
    userScroll.current = performance.now() + 1200
  }
  const gapCount = record?.gaps.length ?? 0
  const visible = (list.length > 0 || gapCount >= 2 || (!live && gapCount > 0)) && (original || translation)
  const factor = captionSize(size).percent / 100
  const align = useCallback(() => {
    const el = view.current
    if (!el || !visible) return
    const saved = pos.current
    if (follow) {
      if (lines.current && spacer.current) followParagraphs(el, lines.current, spacer.current)
      el.scrollTop = el.scrollHeight
    } else if (saved) {
      if (!el.contains(saved.row)) {
        // The first sentence can move inside another paragraph when the
        // user changes grouping while reading older captions.
        const { row, segment } = saved.row.dataset
        const part = el.querySelector('p[data-row="' + row + '"][data-segment="' + segment + '"]')
        saved.row = part?.closest('article') ?? saved.row
      }
      if (el.contains(saved.row)) {
        const rect = saved.row.getBoundingClientRect()
        // A shorter layout may remove the part of a sentence that was above the viewport.
        if (saved.offset <= -rect.height) saved.offset = 0
        el.scrollTop += rect.top - el.getBoundingClientRect().top - saved.offset
      } else el.scrollTop = saved.top
    }
    adjusted.current = el.scrollTop
  }, [follow, visible])
  useLayoutEffect(() => {
    const el = lines.current!
    // Measure the text area even before the first caption, including sidebar and font changes.
    const measure = () => {
      const style = getComputedStyle(el)
      const px = (name: string) => parseFloat(style.getPropertyValue(name))
      const width = el.clientWidth - px('padding-left') - px('padding-right')
      const stamp = px('--time-width')
      const available = width - (live || !record ? 0 : stamp + px('--time-gap')) - px('--column-gap')
      if (live && width > 0) {
        const primary = px('--size') * factor
        const secondary = Math.max(10, px('--secondary') * factor)
        const source = (columns ? available * 0.45 : width) / (translation ? secondary : primary)
        const target = (columns ? available * 0.55 : width) / primary
        const next = { original: original ? source : Infinity, translation: translation ? target : Infinity }
        setWidths((old) =>
          old.original === next.original && old.translation === next.translation ? old : next,
        )
      }
      // Leave at least twelve full-width characters in each column. Phones stack the timestamp.
      onColumnsFit(
        stamp > 0 &&
          available * 0.45 >= 12 * px('--secondary') * factor &&
          available * 0.55 >= 12 * px('--size') * factor,
      )
    }
    measure()
    // Offscreen rows use estimated heights. Keep the same sentence in view as they settle.
    let lineWidth = 0
    const resize = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === el && entry.contentRect.width === lineWidth) continue
        if (entry.target === el) lineWidth = entry.contentRect.width
        measure()
        break
      }
      align()
    })
    resize.observe(el)
    resize.observe(view.current!)
    return () => resize.disconnect()
  }, [factor, onColumnsFit, align, live, record, columns, original, translation])
  function remember() {
    const el = view.current
    if (!el) return
    const top = el.getBoundingClientRect().top
    const first = Array.from(el.querySelectorAll('article')).find(
      (n) => n.getBoundingClientRect().bottom > top,
    )
    if (first)
      pos.current = {
        top: el.scrollTop,
        row: first,
        offset: first.getBoundingClientRect().top - top,
      }
  }
  useLayoutEffect(() => {
    if (live && !previous.current) setFollow(true)
    previous.current = live
    align()
  }, [list, original, translation, columns, grouping, size, align, live, gapCount])
  const blocks: React.ReactNode[] = []
  // Only commit decisions for a rendered frame. Do not mutate shared state
  // during render, or let an abandoned React render influence later captions.
  const newLinks: [string, string | null][] = []
  useLayoutEffect(() => {
    for (const [id, predecessor] of newLinks) paragraphLinks?.set(id, predecessor)
  })
  let gi = 0
  let group: Row[] = []
  function flush() {
    if (!group.length || !record) return
    const first = group[0]
    blocks.push(
      <CaptionLine
        key={first.id}
        rows={group}
        original={original}
        translation={translation}
        ended={!live}
        elapsed={(rowTime(first) ?? record.started) - record.started}
      />,
    )
    group = []
  }
  function gaps(before: number) {
    if (!record) return
    while (gi < record.gaps.length && record.gaps[gi] <= before) {
      const until = record.gaps[gi + 1]
      // Show an active outage once in the live alert, then retain its interval in the transcript.
      if (until !== undefined || !live) {
        flush()
        blocks.push(
          <Gap key={'gap' + gi} kind={record.gapKinds?.[gi / 2]} at={record.gaps[gi]} until={until} />,
        )
      }
      gi += 2
    }
  }
  if (visible && record) {
    for (const row of list) {
      gaps(rowTime(row) ?? record.started)
      if (
        group.length &&
        (!live ||
          grouping === 'sentences' ||
          !canAppend(group, row, paragraphLinks, grouping === 'paragraphs' ? widths : undefined))
      )
        flush()
      if (
        live &&
        paragraphLinks &&
        !paragraphLinks.has(row.id) &&
        ((original && row.original) || (translation && row.translation))
      ) {
        newLinks.push([row.id, group.at(-1)?.id ?? null])
      }
      group.push(row)
    }
    flush()
    gaps(Infinity)
  }
  return (
    <div className="paper">
      <div
        className={'reader size' + size + (columns ? ' columns' : '')}
        data-live={live || undefined}
        data-stacked={(live && original && translation && !columns) || undefined}
        style={{ '--factor': factor } as React.CSSProperties}
        tabIndex={0}
        ref={view}
        onPointerDown={intent}
        onTouchMove={intent}
        onKeyDown={intent}
        onWheel={intent}
        onScroll={(e) => {
          const el = e.currentTarget
          if (el.scrollTop === adjusted.current) return
          adjusted.current = null
          const near = el.scrollHeight - el.scrollTop - el.clientHeight < 32
          if (!near || !live) remember()
          if (performance.now() <= userScroll.current) setFollow(live && near)
        }}
      >
        <div className="lines" ref={lines}>
          {blocks}
        </div>
        {live && visible && <div ref={spacer} aria-hidden="true" />}
        {!visible && children}
      </div>
      {visible && live && !follow && (
        <button
          className="latest"
          onClick={() => {
            userScroll.current = 0
            setFollow(true)
          }}
        >
          <ArrowDown size={17} />
          {t('Back to latest')}
        </button>
      )}
    </div>
  )
}
