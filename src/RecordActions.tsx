import React, { useId, useLayoutEffect, useRef, useState } from 'react'
import { Ellipsis, Pencil, Trash2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { finished, titleLimit, type Removal, type Summary } from './storage.ts'

export type RecordAction = { kind: 'rename'; record: Summary } | Removal

type ActionsProps = {
  record: Summary
  name: string
  removable: boolean
  onChoose: (action: RecordAction) => void
}

export function RecordActions({ record, name, removable, onChoose }: ActionsProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const id = useId()

  useLayoutEffect(() => {
    if (!open) return
    const box = menu.current!
    const button = trigger.current!
    const bounds = button.getBoundingClientRect()
    // Use viewport coordinates so the scrolling history list cannot clip the last item's menu.
    box.style.left = Math.max(8, bounds.right - box.offsetWidth) + 'px'
    box.style.top =
      Math.max(
        8,
        bounds.bottom + box.offsetHeight + 12 <= innerHeight
          ? bounds.bottom + 4
          : bounds.top - box.offsetHeight - 4,
      ) + 'px'
    box.querySelector('button')?.focus({ preventScroll: true })
    const outside = (event: Event) => {
      if (event.target instanceof Node && !button.contains(event.target) && !box.contains(event.target))
        setOpen(false)
    }
    const close = () => setOpen(false)
    // A delayed scroll event can arrive after the trigger has already settled.
    // Ignore that event and scrolling elsewhere, including the live reader.
    const moved = () => {
      if (Math.abs(button.getBoundingClientRect().top - bounds.top) > 1) close()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    document.addEventListener('scroll', moved, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('scroll', moved, true)
      window.removeEventListener('resize', close)
    }
  }, [open])

  const dismiss = () => {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }
  const choose = (kind: 'rename' | 'delete') => {
    dismiss()
    onChoose({ kind, record })
  }
  return (
    <>
      <button
        className="record-more"
        ref={trigger}
        aria-label={t('Record actions for {{name}}', { name })}
        title={t('Record actions')}
        aria-haspopup="menu"
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Ellipsis />
      </button>
      {open && (
        <div
          className="record-menu"
          ref={menu}
          id={id}
          role="menu"
          aria-label={t('Record actions')}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation()
              e.preventDefault()
              dismiss()
            } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
              e.preventDefault()
              const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
              const pos = items.indexOf(document.activeElement as HTMLButtonElement)
              const next =
                e.key === 'Home'
                  ? 0
                  : e.key === 'End'
                    ? items.length - 1
                    : (pos + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
              items[next]?.focus()
            }
          }}
        >
          <button role="menuitem" onClick={() => choose('rename')}>
            <Pencil size={16} />
            {t('Rename')}
          </button>
          <button
            role="menuitem"
            className="record-delete"
            disabled={!removable}
            onClick={() => choose('delete')}
          >
            <Trash2 size={16} />
            {t('Delete')}
          </button>
          {!removable && (
            <small>{t('Finish the translation and confirm it has stopped before deleting.')}</small>
          )}
        </div>
      )}
    </>
  )
}

type DialogProps = {
  action: RecordAction
  date: string
  onSave: (name: string) => Promise<boolean>
  onClose: () => void
}

export function RecordDialog({ action, date, onSave, onClose }: DialogProps) {
  const { t } = useTranslation()
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const fieldId = useId()
  const clear = action.kind === 'clear'
  const [name, setName] = useState(clear ? '' : (action.record.title ?? ''))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const rename = action.kind === 'rename'
  const disabled = busy || (rename && (!name.trim() || name.trim() === action.record.title))

  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    if (input.current) {
      input.current.focus()
      input.current.select()
    }
    return () => el.close()
  }, [])

  const save = async () => {
    if (disabled) return
    setBusy(true)
    try {
      if (await onSave(name.trim())) onClose()
      else
        setError(
          clear
            ? 'History changed or is in use. Nothing was deleted. Reopen Clear all to try again.'
            : 'This record changed or is in use. Reopen its actions and try again.',
        )
    } catch {
      setError('Storage unavailable')
    } finally {
      setBusy(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      className="record-dialog"
      aria-label={t(clear ? 'Clear all history?' : rename ? 'Rename record' : 'Delete record')}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) onClose()
      }}
      onClick={(e) => {
        if (e.currentTarget === e.target && !busy) onClose()
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <div className="panel-title">
          <h2>{t(clear ? 'Clear all history?' : rename ? 'Rename record' : 'Delete this local record?')}</h2>
          <button type="button" className="icon" aria-label={t('Close')} disabled={busy} onClick={onClose}>
            <X />
          </button>
        </div>
        <div className="panel-body">
          {clear ? (
            <>
              <strong>
                {action.history.records.length === 0
                  ? t('This permanently deletes all saved captions from this browser.')
                  : action.history.records.length === 1
                    ? t('This permanently deletes 1 record and all saved captions from this browser.')
                    : t(
                        'This permanently deletes all {{total}} records and all saved captions from this browser.',
                        {
                          total: action.history.records.length,
                        },
                      )}
              </strong>
              {action.history.records.some((r) => !finished(r)) && (
                <p className="warning">
                  {t(
                    'This includes records with unconfirmed stops. Clearing history does not stop remote tasks. Charges may continue.',
                  )}
                </p>
              )}
            </>
          ) : rename ? (
            <>
              <label htmlFor={fieldId}>{t('Record name')}</label>
              <input
                id={fieldId}
                ref={input}
                type="text"
                dir="auto"
                autoComplete="off"
                maxLength={titleLimit}
                placeholder={date}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </>
          ) : (
            <>
              <strong dir="auto">{action.record.title || date}</strong>
              {action.record.title && <small>{date}</small>}
              <p>{t('This permanently deletes the text from this browser.')}</p>
            </>
          )}
          {error && (
            <p className="warning" role="alert">
              {t(error)}
            </p>
          )}
          <div className="group">
            <button type="button" onClick={onClose} disabled={busy}>
              {t('Cancel')}
            </button>
            <button type="submit" className={rename ? 'primary' : 'danger'} disabled={disabled}>
              {t(clear ? 'Clear all' : rename ? 'Save' : 'Delete')}
            </button>
          </div>
        </div>
      </form>
    </dialog>
  )
}
