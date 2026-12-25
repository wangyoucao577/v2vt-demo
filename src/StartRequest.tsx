import { useTranslation } from 'react-i18next'
import { CopyButton } from './BasicInfo.tsx'

export function StartRequest({ body, url, engine }: { body: string; url: string; engine: string }) {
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
          <div className="basic-heading request-url-heading">
            <b>{t('Join API URL')} · POST</b>
            <CopyButton text={url} name={t('Copy Join URL')} />
          </div>
          <code className="request-url">{url || '—'}</code>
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
          'Only credential fields such as keys and tokens are redacted. This snapshot and URL are excluded from the diagnostic report.',
        )}
      </p>
    </section>
  )
}
