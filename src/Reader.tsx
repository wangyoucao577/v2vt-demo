import React, { memo, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, TriangleAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { captionSize } from './TextSize.tsx'
import { clock, locale } from './i18n.ts'
import { gapLabel, type GapKind } from './connections.ts'
import type { Summary } from './storage.ts'
import type { Row } from './core.ts'

const CaptionLine = memo(function CaptionLine({
  row,
  original,
  translation,
  ended,
  start,
}: {
  row: Row
  original: boolean
  translation: boolean
  ended: boolean
  start: number
}) {
  const { t } = useTranslation()
  const at = row.firstAt ?? row.original?.received ?? row.translation?.received ?? start
  const incomplete = ended && (!row.original?.final || !row.translation?.final)
  const showOriginal = original && row.original
  const showTranslation = translation && row.translation
  if (!showOriginal && !showTranslation && !incomplete) return null
  if (!original && !translation) return null
  return (
    <article data-row={row.order} data-segment={row.segment ?? 0}>
      <time>{clock((at - start) / 1000)}</time>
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
  size,
  live,
  children,
}: {
  list: Row[]
  record?: Summary
  original: boolean
  translation: boolean
  size: number
  live: boolean
  children: React.ReactNode
}) {
  const { t } = useTranslation()
  const view = useRef<HTMLDivElement>(null)
  const [follow, setFollow] = useState(live)
  const pos = useRef<{ top: number; id: string; offset: number } | null>(null)
  const previous = useRef(live)
  const userScroll = useRef(0)
  const intent = () => {
    userScroll.current = performance.now() + 1200
  }
  const gapCount = record?.gaps.length ?? 0
  const visible = (list.length > 0 || gapCount >= 2 || (!live && gapCount > 0)) && (original || translation)
  useLayoutEffect(() => {
    const el = view.current
    if (!el || !live || !follow || !visible) return
    const resize = new ResizeObserver(() => {
      el.scrollTop = el.scrollHeight
    })
    resize.observe(el)
    if (el.firstElementChild) resize.observe(el.firstElementChild)
    return () => resize.disconnect()
  }, [live, follow, visible])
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
        id: first.dataset.row!,
        offset: first.getBoundingClientRect().top - top,
      }
  }
  useLayoutEffect(() => {
    const el = view.current
    if (!el) return
    if (live && !previous.current) setFollow(true)
    previous.current = live
    if (!visible) return
    if (follow) el.scrollTop = el.scrollHeight
    else if (pos.current) {
      const saved = pos.current
      const target = el.querySelector('article[data-row="' + saved.id + '"]')
      if (target)
        el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top - saved.offset
      else el.scrollTop = saved.top
    }
  }, [list, original, translation, size, follow, visible, live, gapCount])
  const blocks: React.ReactNode[] = []
  let gi = 0
  function gaps(before: number) {
    if (!record) return
    while (gi < record.gaps.length && record.gaps[gi] <= before) {
      const until = record.gaps[gi + 1]
      // Show an active outage once in the live alert, then retain its interval in the transcript.
      if (until !== undefined || !live)
        blocks.push(
          <Gap key={'gap' + gi} kind={record.gapKinds?.[gi / 2]} at={record.gaps[gi]} until={until} />,
        )
      gi += 2
    }
  }
  if (visible && record) {
    for (const row of list) {
      gaps(row.firstAt ?? row.original?.received ?? row.translation?.received ?? 0)
      blocks.push(
        <CaptionLine
          key={row.id}
          row={row}
          original={original}
          translation={translation}
          ended={!live}
          start={record.started}
        />,
      )
    }
    gaps(Infinity)
  }
  return (
    <div className="paper">
      <div
        className={'reader size' + size}
        style={{ '--factor': captionSize(size).percent / 100 } as React.CSSProperties}
        tabIndex={0}
        ref={view}
        onPointerDown={intent}
        onTouchMove={intent}
        onKeyDown={intent}
        onWheel={intent}
        onScroll={(e) => {
          const el = e.currentTarget
          const near = el.scrollHeight - el.scrollTop - el.clientHeight < 32
          if (!near) remember()
          if (live && performance.now() <= userScroll.current) setFollow(near)
        }}
      >
        {visible ? <div className="lines">{blocks}</div> : children}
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
