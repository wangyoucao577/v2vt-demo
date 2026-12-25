import { useTranslation } from 'react-i18next'
import { CopyButton } from './BasicInfo.tsx'

export function StartRequest({ body, engine }: { body: string; engine: string }) {
  const { t } = useTranslation()
  return (
    <section className="start-request">
      <div className="basic-heading">
        <h3>{t('Start request body')}</h3>
        <CopyButton text={body} name={t('Copy request body')} all />
      </div>
      {body ? (
        <>
          <p>{engine === 'stt' ? 'Agora STT' : 'Agora V2VT'} · JSON</p>
          <details open>
            <summary>{t('Redacted parameters')}</summary>
            <pre tabIndex={0} aria-label={t('Start request body')}>
              {body}
            </pre>
          </details>
        </>
      ) : (
        <p>{t('No captured start request. Available after a new start on this version.')}</p>
      )}
      <p className="sub">
        {t(
          'Credentials, IDs, personal vocabulary and other text values are redacted. This snapshot is excluded from the diagnostic report.',
        )}
      </p>
    </section>
  )
}
