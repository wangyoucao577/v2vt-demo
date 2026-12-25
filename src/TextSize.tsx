import React, { useLayoutEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Minus, Plus } from 'lucide-react'
import { preference, remember } from './i18n.ts'

// The original four settings use keys 0–3. Keep them stable across upgrades.
export const captionSizes = [
  { id: -3, percent: 60, label: 'Smallest' },
  { id: -2, percent: 68, label: 'Tiny' },
  { id: -1, percent: 76, label: 'Extra small' },
  { id: 0, percent: 85, label: 'Small' },
  { id: 1, percent: 100, label: 'Standard' },
  { id: 2, percent: 120, label: 'Large' },
  { id: 3, percent: 145, label: 'Extra large' },
  { id: 4, percent: 170, label: 'Largest' },
]

export function captionSize(id: number) {
  return captionSizes.find((entry) => entry.id === id) ?? captionSizes.find((entry) => entry.id === 0)!
}

const scales = Array.from({ length: 11 }, (_, i) => 75 + i * 5)
export function useInterfaceScale() {
  const [scale, setScale] = useState(() => {
    const saved = Number(preference('interfaceScale'))
    return scales.includes(saved) ? saved : 100
  })
  useLayoutEffect(() => {
    document.documentElement.style.fontSize = scale + '%'
  }, [scale])
  return {
    scale,
    change: (next: number) => {
      if (!scales.includes(next)) return
      setScale(next)
      remember('interfaceScale', String(next))
    },
  }
}

export function InterfaceScale({ scale, change }: ReturnType<typeof useInterfaceScale>) {
  const { t } = useTranslation()
  return (
    <section>
      <h3>{t('Interface text size')}</h3>
      <div className="interface-scale">
        <button
          aria-label={t('Decrease interface text size')}
          disabled={scale === scales[0]}
          onClick={() => change(scale - 5)}
        >
          <Minus size={16} />
        </button>
        <label>
          {scale}% <ChevronDown size={16} />
          <select
            aria-label={t('Interface text size')}
            value={scale}
            onChange={(e) => change(Number(e.target.value))}
          >
            {scales.map((value) => (
              <option key={value} value={value}>
                {value}%{value === 100 ? ' · ' + t('Standard') : ''}
              </option>
            ))}
          </select>
        </label>
        <button
          aria-label={t('Increase interface text size')}
          disabled={scale === scales.at(-1)}
          onClick={() => change(scale + 5)}
        >
          <Plus size={16} />
        </button>
      </div>
      <p className="scale-hint">{t('Use Aa in the toolbar to resize captions separately.')}</p>
    </section>
  )
}
