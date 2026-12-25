import React, { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { preference, remember } from './i18n.ts'

const minimum = 200
const workspaceMinimum = 640

type Props = { children: React.ReactNode; hidden: boolean; inert: boolean }

export function Sidebar({ children, hidden, inert }: Props) {
  const { t } = useTranslation()
  const [viewport, setViewport] = useState(window.innerWidth)
  const [preferred, setPreferred] = useState(() => Number(preference('sidebarWidth')))
  const drag = useRef<{ x: number; width: number; preferred: number } | undefined>(undefined)
  const maximum = Math.max(minimum, viewport - workspaceMinimum)
  const clamp = (value: number) => Math.round(Math.max(minimum, Math.min(maximum, value)))
  const automatic = Math.max(235, Math.min(288, viewport * 0.186))
  const width = clamp(preferred > 0 ? preferred : automatic)

  // Only constrain the rendered width when the window shrinks. Keep the saved choice intact.
  useEffect(() => {
    const resize = () => setViewport(window.innerWidth)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])

  const commit = (value: number) => {
    setPreferred(value)
    remember('sidebarWidth', String(value))
  }

  return (
    <div className="rail" id="history-sidebar" style={{ width }} hidden={hidden} inert={inert}>
      {children}
      <div
        className="rail-resize"
        role="separator"
        aria-label={t('Resize sidebar')}
        aria-orientation="vertical"
        aria-valuemin={minimum}
        aria-valuemax={maximum}
        aria-valuenow={width}
        aria-controls="history-sidebar"
        title={t('Drag to resize. Double-click to reset.')}
        tabIndex={0}
        onDoubleClick={() => commit(0)}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 40 : 10
          if (e.key === 'ArrowLeft') commit(clamp(width - step))
          else if (e.key === 'ArrowRight') commit(clamp(width + step))
          else if (e.key === 'Home') commit(minimum)
          else if (e.key === 'End') commit(maximum)
          else if (e.key === 'Enter') commit(0)
          else return
          e.preventDefault()
        }}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0) return
          e.preventDefault()
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { x: e.clientX, width, preferred }
        }}
        onPointerMove={(e) => {
          const start = drag.current
          if (start && e.currentTarget.hasPointerCapture(e.pointerId))
            setPreferred(clamp(start.width + e.clientX - start.x))
        }}
        onPointerUp={(e) => {
          const start = drag.current
          if (!start || !e.currentTarget.hasPointerCapture(e.pointerId)) return
          drag.current = undefined
          if (e.clientX === start.x) setPreferred(start.preferred)
          else commit(clamp(start.width + e.clientX - start.x))
        }}
        onLostPointerCapture={() => {
          if (drag.current) setPreferred(drag.current.preferred)
          drag.current = undefined
        }}
      />
    </div>
  )
}
