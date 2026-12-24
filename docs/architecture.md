# Architecture and behavior

## Request path

On the production hostname, a request without a session can reach only the sign-in prompt and authentication routes. The Worker validates the session before fetching any application assets or handling a translation API request. Login state, session, deployment and optional integration credentials have separate purposes. The local supervisor uses its existing loopback-only boundary. See [Operations](operations.md) for binding and session lifetimes.

The React client owns a session independently of rendering and localization. A browser tab requests its microphone only in response to a user action or when resuming a known active record after an allowed reload. Chrome can provide input frames independently of playback policy. Browsers without the frame processor use Web Audio analysis. Device labels describe the effective route where available. A live track, moving sample counters, outgoing packets and remote captions are distinct observations.

The browser publishes one local audio track through the RTC SDK and listens for captions through the RTM SDK. No audio, transcript, signing secret or long-lived service credential is sent to a custom data store on the server. The Worker checks the authenticated identity, issues short client permissions and coordinates remote operations with a SQLite Durable Object per run. Source and target pairs are validated by the server.

In GitHub mode the Worker scopes each request ID to the signed numeric GitHub user ID. The server assigns a random provider name and channel when creating a run. Retries and resumes reuse that channel even when another account supplies the same request ID. Separate starts use separate channels, users and local records. A reload checks the original run, acquires local ownership when supported and advances the server control generation. A late command from an older generation must fail. A stopped run can continue as a new segment of the same local record. There is no account-wide single-session lock.

## Captions and storage

Messages are filtered by channel, sender and input identity before parsing. A stable utterance identity is used when present. Originals and translations advance independently. Final versions reject older drafts. Inputs without safe identity remain unpaired, conflicting finals are marked, and repeated wording in distinct turns stays distinct.

The reader follows new content until a user moves back. Toggling a language affects presentation only. A local transaction queue keeps the latest pending revision per row. A failed write is immediately visible. Ten continuous minutes of write failure or 2 MiB of pending text triggers a protective stop, whichever comes first. Do not close the tab while writes are outstanding. History deletion is scoped to one completed record.

## Recovery decisions

A normal stop immediately tears down capture, requests remote termination, drains available captions briefly and checks the remote state. A 30-second target applies to normal stop confirmation. The Worker monitors a separate 60-second lease refreshed approximately every 10 seconds. When the browser disappears, the alarm checks the persisted state before attempting cleanup. Platform outages can delay alarms. The external service must also enforce its configured idle protection.

An ambiguous start is reconciled using the stored identity. A missing response or one empty lookup cannot establish termination. Never create another run just to discover what happened to the first. A remote stop still pending is actionable from the associated history record.

## Scope

Only microphone input, text captions and local history are supported. There is no system audio capture, meeting management, speech playback or remote transcript synchronization. A language accepted at startup does not guarantee language identification accuracy or correct handling of code switching.
