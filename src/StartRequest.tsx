import { useTranslation } from 'react-i18next'
import { CopyButton } from './BasicInfo.tsx'
import type { JoinResponse } from './contract.ts'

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

export function JoinResponsePanel({ response }: { response?: JoinResponse }) {
  const { t } = useTranslation()
  const id = response?.requestId ?? ''
  return (
    <section className="join-response">
      <h3>{t('Join API Response')}</h3>
      {!response ? (
        <p>{t('No Join response captured for this session.')}</p>
      ) : (
        <>
          <dl>
            <div>
              <dt>{t('HTTP status')}</dt>
              <dd>{response.http ?? '—'}</dd>
            </div>
            <div>
              <dt>{t('Join duration')}</dt>
              <dd>{response.elapsedMs} ms</dd>
            </div>
            <div>
              <dt>{t('Request ID')}</dt>
              <dd>
                <span>{id || '—'}</span>
                {id && <CopyButton text={id} name={t('Copy request ID')} />}
              </dd>
            </div>
          </dl>
          {response.body ? (
            <RequestCode
              label={t('Response body')}
              value={response.body}
              copyName={t('Copy response body')}
              className="response-body"
            />
          ) : (
            <p>
              {t(
                !response.http
                  ? 'No HTTP response received.'
                  : response.body === ''
                    ? 'The response body was empty.'
                    : 'Could not read the response body.',
              )}
            </p>
          )}
          <p className="sub">
            {t('Credential values are masked. This response is excluded from the diagnostic report.')}
          </p>
        </>
      )}
    </section>
  )
}
