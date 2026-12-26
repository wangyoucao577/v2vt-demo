import { useTranslation } from 'react-i18next'
import { CopyButton } from './BasicInfo.tsx'

function RequestCode({
  label,
  value,
  copyName,
  className,
}: {
  label: string
  value: string
  copyName: string
  className: string
}) {
  return (
    <div className={'request-code ' + className}>
      <div className="request-code-title">
        <span>{label}</span>
        <CopyButton text={value} name={copyName} />
      </div>
      <pre tabIndex={0} aria-label={label}>
        <code className={className === 'request-url-block' ? 'request-url' : undefined}>{value || '—'}</code>
      </pre>
    </div>
  )
}

export function StartRequest({ body, url, engine }: { body: string; url: string; engine: string }) {
  const { t } = useTranslation()
  return (
    <section className="start-request">
      <h3>{t('Start request body')}</h3>
      {body ? (
        <p>{engine === 'stt' ? 'Agora STT' : 'Agora V2VT'} · JSON</p>
      ) : (
        <p>{t('No captured start request. Available after a new start on this version.')}</p>
      )}
      <RequestCode
        label={t('Join API URL') + ' · POST'}
        value={url}
        copyName={t('Copy Join URL')}
        className="request-url-block"
      />
      <RequestCode
        label={t('Request body')}
        value={body}
        copyName={t('Copy request body')}
        className="request-body"
      />
      <p className="sub">
        {t(
          'Only credential fields such as keys and tokens are redacted. This snapshot and URL are excluded from the diagnostic report.',
        )}
      </p>
    </section>
  )
}
