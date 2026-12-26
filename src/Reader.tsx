import React, { memo, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, TriangleAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { captionSize } from './TextSize.tsx'
import { clock, locale } from './i18n.ts'
import { gapLabel, type GapKind } from './connections.ts'
import type { Summary } from './storage.ts'
import type { Row } from './core.ts'

const timestampIntervalMs = 15_000

const CaptionLine = memo(function CaptionLine({
  row,
  original,
  translation,
  ended,
  elapsed,
  quietTime,
}: {
  row: Row
  original: boolean
  translation: boolean
  ended: boolean
  elapsed: number
  quietTime: boolean
}) {
  const { t } = useTranslation()
  const incomplete = ended && (!row.original?.final || !row.translation?.final)
  const showOriginal = original && row.original
  const showTranslation = translation && row.translation
  if (!showOriginal && !showTranslation && !incomplete) return null
  if (!original && !translation) return null
  return (
    <article data-row={row.order} data-segment={row.segment ?? 0} tabIndex={quietTime ? -1 : undefined}>
      <time className={quietTime ? 'on-demand' : undefined}>{clock(elapsed / 1000)}</time>
      <div>
        {showOriginal && (
          <p
            dir="auto"
            lang={showOriginal.language}
            data-side="original"
            data-final={showOriginal.final}
            className={translation ? 'minor' : ''}
          >
            {showOriginal.text}
            {!showOriginal.final && !ended && <em />}
          </p>
        )}
        {showTranslation && (
          <p
            dir="auto"
            lang={showTranslation.language}
            data-side="translation"
            data-final={showTranslation.final}
          >
            {showTranslation.text}
            {!showTranslation.final && !ended && <em />}
          </p>
        )}
        {(row.conflict || incomplete) && (
          <small className="warning">{t(row.conflict ? 'Conflicting versions' : 'Incomplete')}</small>
        )}
      </div>
    </article>
  )
})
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
export function Reader({
  list,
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
  const [follow, setFollow] = useState(live)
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
    if (follow) el.scrollTop = el.scrollHeight
    else if (saved) {
      if (el.contains(saved.row)) {
        const rect = saved.row.getBoundingClientRect()
        // A shorter layout may remove the part of a sentence that was above the viewport.
        const offset = saved.offset <= -rect.height ? 0 : saved.offset
        el.scrollTop += rect.top - el.getBoundingClientRect().top - offset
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
      const available = width - stamp - px('--time-gap') - px('--column-gap')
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
  }, [factor, onColumnsFit, align])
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
  }, [list, original, translation, columns, size, align, live, gapCount])
  const blocks: React.ReactNode[] = []
  let gi = 0
  let lastStamp = -Infinity
  function gaps(before: number) {
    if (!record) return
    while (gi < record.gaps.length && record.gaps[gi] <= before) {
      const until = record.gaps[gi + 1]
      // Show an active outage once in the live alert, then retain its interval in the transcript.
      if (until !== undefined || !live) {
        lastStamp = -Infinity
        blocks.push(
          <Gap key={'gap' + gi} kind={record.gapKinds?.[gi / 2]} at={record.gaps[gi]} until={until} />,
        )
      }
      gi += 2
    }
  }
  if (visible && record) {
    for (const row of list) {
      const at = row.firstAt ?? row.original?.received ?? row.translation?.received ?? record.started
      gaps(at)
      // Hidden single-language rows must not consume the next visible timestamp.
      if (live && !(original && row.original) && !(translation && row.translation)) continue
      const quietTime = live && at - lastStamp < timestampIntervalMs
      if (!quietTime) lastStamp = at
      blocks.push(
        <CaptionLine
          key={row.id}
          row={row}
          original={original}
          translation={translation}
          ended={!live}
          elapsed={at - record.started}
          quietTime={quietTime}
        />,
      )
    }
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
