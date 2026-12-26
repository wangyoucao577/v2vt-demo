# Architecture and behavior

## Request path

On the production hostname, a request without a session can reach only the sign-in prompt and authentication routes. The Worker validates the session before fetching any application assets or handling a translation API request. Login state, session, deployment and optional integration credentials have separate purposes. The local supervisor uses its existing loopback-only boundary. See [Operations](operations.md) for binding and session lifetimes.

The React client owns a session independently of rendering and localization. A browser tab requests its microphone only in response to a user action or when resuming a known active record after an allowed reload. Chrome can provide input frames independently of playback policy. Browsers without the frame processor use Web Audio analysis. Device labels describe the effective route where available. A live track, moving sample counters, outgoing packets and remote captions are distinct observations.

The browser publishes one local audio track through the RTC SDK. V2VT receives captions through RTM. STT receives gzip JSON through the RTC data stream and requires browser support for DecompressionStream. It skips the RTM download, login, subscription and renewal. The STT receiver validates the bot and audio UID, bounds decompression, processes updates in order and pairs each sentence by run, UID and sentence ID. A stable prefix and an interim suffix can arrive in the same message. Only fully final snapshots are marked final. No audio, transcript, signing secret or long-lived service credential is sent to a custom data store on the server. The Worker checks the authenticated identity, issues short client permissions and coordinates remote operations with a SQLite Durable Object per run. Source and target pairs are validated by the server.

In GitHub mode the Worker scopes each request ID to the signed numeric GitHub user ID. The server assigns a random provider name and channel when creating a run. Retries and resumes reuse that channel even when another account supplies the same request ID. Separate starts use separate channels, users and local records. A reload checks the original run, acquires local ownership when supported and advances the server control generation. A late command from an older generation must fail. A stopped run can continue as a new segment of the same local record. There is no account-wide single-session lock.

The Worker stores the selected engine on the first prepare. Ticket renewals, task reconciliation and shutdown use that stored engine. IndexedDB records retain it for reload and resume, independent of the current browser preference. Records created before engine selection default to V2VT. STT only subscribes to the current publisher. If startup is uncertain, the Worker checks all task states for the run's unique channel and requires an unambiguous match. An empty leave response or a missing task alone cannot confirm shutdown.

V2VT request construction removes the legacy `parameters.cascading_graph` option and omits empty `parameters` and `llm` objects. Other explicit provider options remain in the outbound request and its diagnostic snapshot.

## Languages and vocabulary

Both engines validate directions against the same versioned catalog. Auto is passed through as a single input, and the STT receiver accepts detected source languages while checking the publisher, audio UID and target. Legacy pair fields in the configuration response remain available for older clients.

Personal vocabulary uses an account-specific key in a separate IndexedDB database. The scope is derived from the authenticated subject and checked again at startup. This logical separation does not protect against someone who controls the browser profile. The browser only sends enabled fields when starting a new agent. Resuming an existing agent does not resend them. The Worker validates the engine-specific fields and forwards them to the provider. A separate 1 MiB UTF-8 transport budget applies to start requests, with no client-side keyword counter or truncation.

Before an outbound start, the provider adapter captures the serialized JSON it is about to send with credential fields masked, plus the exact Join API URL. Task metadata and local history retain this snapshot for Diagnostics, including on a failed start. Keys, tokens, secrets, passwords, certificates and authorization fields are masked recursively. Identifiers, vocabulary, prompts, model names and other settings remain intact. The authenticated panel can copy the body and URL separately. Default diagnostic reports exclude both. Existing snapshots cannot recover values masked by an earlier version.

The Worker measures Join from dispatch through the response body read. It keeps the HTTP status, elapsed milliseconds, provider request ID and credential-masked response in a separate snapshot. A request ID header takes precedence over an explicit request ID in the payload. The panel displays JSON or plain text, distinguishes missing and empty bodies, and preserves the snapshot across reloads with the corresponding run. Lookup, heartbeat and leave operations cannot overwrite it. The default report excludes it.

## Captions and storage

Messages are filtered by channel, sender and input identity before parsing. A stable utterance identity is used when present. Originals and translations advance independently. Final versions reject older drafts. Inputs without safe identity remain unpaired, conflicting finals are marked, and repeated wording in distinct turns stays distinct.

The reader fills the available space before scrolling. At the lower edge it leaves up to a quarter of the viewport for incoming text, limited by the height of the newest paragraph. The next lines consume this space without moving earlier text. The reader follows new content until a user moves back. At that point it keeps the first visible sentence in place as rows resize. Live captions and history share a browser-local layout preference. If a column would fit fewer than twelve full-width characters at the selected caption size, the reader temporarily stacks the two languages.

Both live bilingual layouts reserve one line for each language, even when the translation arrives first. Longer text can wrap. Live captions have no timestamp gutter, including while scrolling back. Once stopped, the reader shows individual sentences and their timestamps, as it does in history.

Live grouping is a browser preference independent of bilingual layout. Both languages use the same boundaries. Paragraphs (the default) treats a leading space as a continuation cue even after a period and before a capital letter. Unfinished phrases can continue across turns. Speaker questions, explicit line breaks, gaps, pauses, and changes of input or language take priority. At a sentence or clause boundary the reader estimates line count from the visible widths and caption sizes, aiming for about four to six lines. It retains original whitespace in both languages.

Short groups preserves the earlier rules for up to three short turns, including the existing length limits. Sentences renders one row per engine turn, with partial and final versions in the same row. No mode buffers text to wait for another turn.

The reader remembers each displayed turn's predecessor or paragraph start in memory separately for each grouping mode in the current session. Later punctuation, revisions and delayed translations update the text in place. Long text can wrap, and a conflicting version marks the paragraph. Breaks, segment changes and intervening turns still interrupt a join. Each part keeps its own text, order, segment and finality for measurement. Grouping never changes the stored rows.

Layout and language visibility affect presentation only. A local transaction queue keeps the latest pending revision per row. A failed write is immediately visible. Ten continuous minutes of write failure or 2 MiB of pending text triggers a protective stop, whichever comes first. Do not close the tab while writes are outstanding.

Single-record deletion requires a finished record. **Clear all** reads a fresh snapshot of both history stores, including interrupted sessions, pending stops and captions without summaries. The browser acquires per-record locks where supported and rechecks the snapshot in one IndexedDB transaction. Concurrent changes or a busy writer cancel the entire operation. On confirmation, both stores are cleared together. Only a new translation can insert a summary, so late updates cannot restore deleted records.

## Recovery decisions

A normal stop immediately tears down capture, requests remote termination, drains available captions briefly and checks the remote state. A 30-second target applies to normal stop confirmation. The Worker monitors a separate 60-second lease refreshed approximately every 10 seconds. When the browser disappears, the alarm checks the persisted state before attempting cleanup. Platform outages can delay alarms. The external service must also enforce its configured idle protection.

An ambiguous start is reconciled using the stored identity. A missing response or one empty lookup cannot establish termination. Server-side supervision continues independently of local history and user retries.

The Worker keeps the initial start HTTP status and a safe error code separate from later lookups and stop attempts. Join calls have a ten-second timeout. Other provider calls keep their 5.5-second timeout. The frontend allows eighteen seconds for submission and status fallback, then releases local media and allows an explicit retry. On Join timeout, the Worker persists the stop intent, schedules an alarm for 500 ms later and returns the timeout before looking up or leaving the task. The frontend shows a timeout error and dispatches an automatic stop command without waiting for cleanup. The Worker resolves the original Agent ID, sends leave and keeps checking until termination is confirmed, with progressively longer intervals for repeated empty results. There is no manual Check stop control or retry confirmation dialog. Delayed cleanup replies can update only their original local record. A confirmed running task still uses the normal stop path.

## Scope

Only microphone input, text captions and local history are supported. There is no system audio capture, meeting management, speech playback or remote transcript synchronization. A language accepted at startup does not guarantee language identification accuracy or correct handling of code switching.
