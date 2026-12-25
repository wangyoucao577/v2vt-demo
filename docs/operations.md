# Protected deployment

The checked-in configuration contains no account identifiers, credentials, private service profiles or production domain. Standard browser previews have no live service. The release workflow is off until the owner provisions the following prerequisites.

## Production prerequisites

1. Prepare an owner-controlled Workers Free account and a single canonical workers.dev hostname. Keep the Worker in front of every route with `run_worker_first`. Do not enable Workers Builds. Keep version URLs disabled and keep other environments separate from live resources.
2. Register a dedicated [GitHub OAuth App](https://github.com/settings/developers) with homepage `https://<SITE_HOST>/` and callback `https://<SITE_HOST>/auth/callback`. Leave device flow disabled. Use the repository owner's numeric GitHub user ID for `OWNER_GITHUB_ID`. The login requests no OAuth scopes and checks the user ID on every sign-in.
3. Prepare the empty Worker as described below. The owner sets production Worker Secrets directly through Cloudflare before the first release. Use interactive prompts or the dashboard. Keep all values outside version control. Do not use client environment variables, build-time substitutions, or an application settings form for credentials.
4. Provision the SQLite Durable Object binding and its initial migration with the protected first release. The worker validates the canonical host and application JWT before serving static files or API requests. Anonymous, missing and mismatched claims must fail closed.
5. Protect main with PR-only changes, the required **Verify** check, no force pushes and no permission bypass. Limit deployment permissions to trusted code. Restrict the GitHub production environment to the main branch. Provision the initial branch and first protected deployment separately if there is no existing deployment to roll back to.

| Worker binding | Purpose |
|---|---|
| AGORA_APP_ID, AGORA_APP_CERTIFICATE | Dedicated live project credentials. The browser receives only the App ID and short client permissions |
| SERVICE_PROFILE | Server-only JSON supplied by the service operator. Use the approved service path, server-side feature properties, legacy direction hints and positive idle timeout. Keep this out of GitHub |
| OAUTH_CLIENT_ID, OAUTH_CLIENT_SECRET | Credentials from the dedicated GitHub OAuth App, stored only on the Worker |
| OWNER_GITHUB_ID | Numeric ID of the single owner of the deployment repository |
| ALLOWED_GITHUB_USERS | Optional comma-separated GitHub usernames for translation access. Omit for owner-only access |
| SESSION_SECRET | Independent random session signing secret with at least 32 bytes of entropy. Rotate to invalidate existing sessions |
| AUTH_MODE, SITE_HOST, DEPLOY_REPO_ID | The GitHub release sets these to `github`, the canonical hostname and the numeric deployment repository ID |
| TEST_SECRET | Optional, disabled when absent. Use a separate random key for supervised integration tests only |
| ENABLE_AGENT | Set to `yes` only for an authorized live service |

Deployment uses the production GitHub Environment secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Set its `SITE_HOST` variable to the protected Worker hostname without a scheme or path. Store neither Agora credential in GitHub. Scope the deployment API token to the required account and Worker operations. Deployment authority can alter code that reads Worker Secrets.

## Prepare the private Worker once

1. Confirm the account is on Workers Free and the account subdomain matches `SITE_HOST`. Set the two deployment secrets above in the main-only `production` environment. The [create operation](https://developers.cloudflare.com/api/resources/workers/subresources/beta/subresources/workers/methods/create/) accepts Workers Scripts Write for that account. Leave the repository variable `TINGYI_RELEASE` unset.
2. As the personal repository owner, open **Actions → Verify and publish → Run workflow**. Select protected `main` and exactly one preparation option per run. Inspect **Prepare private Worker** after each run. A skipped job does not confirm preparation. PRs, pushes and reruns cannot trigger this job. Manual runs cannot execute the release job.
3. For a new installation, select **Create an empty tingyi Worker**. After Verify and a current-commit check, the job checks the account subdomain and the Worker name. It sends a single create-only request with the public subdomain and previews disabled. It checks the saved settings and requires an empty version list. It uploads no code, bindings or assets.
4. Cloudflare disables version settings on a Worker without versions. Confirm that the Worker has no routes, previews or versions. In a separate run choose only **Initialize an existing private zero-version Worker**. This activates a single module returning HTTP 403 on every request, with no bindings or assets. It leaves public access disabled and verifies the active version. The placeholder cannot serve the app or pass the app health check.
5. If any check fails, inspect the Worker and versions before taking further action. An interrupted request may have succeeded. Never overwrite an existing version to retry. Confirm the production URL, preview URLs and custom routes are inactive before adding secrets under **Settings → Runtime variables and secrets → Production**. Keep the release switch off until all prerequisites are confirmed.

## Check preview isolation before publishing

- For each runtime secret select **Production** only, leave **Previews** unchecked and mark the value **Secret**. After saving, refresh and check the names and types in both **Production** and **Previews Base**. Never include values in a report.
- Keep production bindings out of [Previews Base](https://developers.cloudflare.com/workers/previews/configuration/#secrets). New previews copy its secrets. Removing a base secret does not remove it from existing previews. Inspect any existing previews separately before proceeding. If a production credential was accessible to a preview, keep publication paused and have the owner revoke or rotate the affected credential.
- Keep **Preview URLs** disabled. The protected release enables only the canonical production hostname. Verify that no custom routes expose an alternate entry point. Enable the production service only with owner approval. The automatic health check does not start a translation.

## STT prerequisites

For the STT option, enable [Real-Time Speech-to-Text](https://docs.agora.io/en/realtime-media/speech-to-text/get-started/quickstart) on the same Agora project. The Worker uses the existing project bindings to issue RTC credentials for the STT 7.x API. The live-service switch applies to both engines. Selectable directions come from the shared catalog. The provider may reject unsupported combinations or Auto. **Check connection** checks the selected engine's list API. It cannot confirm audio delivery or translation quality.

STT incurs [transcription and translation charges](https://docs.agora.io/en/realtime-media/speech-to-text/reference/pricing). The application uses one target and one input language. No cloud caption recording is requested. For a pending stop, use **Check stop** on the original record before starting another session.

After a rejected start, check **Diagnostics → Service and timing → Start HTTP** and **Start error**. Adjust the language or vocabulary if indicated, then select **Try again**. An empty lookup (`NO_MATCH`) leaves the start unconfirmed. The original task remains under background supervision. Check it from **History** before accepting the risk of a second charge. Older records may lack the original start response.

If a stop is unconfirmed, use **Check stop** before clearing history if you need the local status link. Clearing local records removes that link and leaves the Worker's task recovery and any service charges unchanged.

## Manage GitHub access

1. Open the Worker's **Settings → Runtime variables and secrets → Production**. Add or edit `ALLOWED_GITHUB_USERS` as a **Secret**. Leave **Previews** unchecked. Keep `OWNER_GITHUB_ID` unchanged.
2. Enter the complete list of GitHub logins, for example `alice,bob`. Omit the leading @. Matching ignores case, surrounding whitespace, duplicates and empty entries. Only full names match. Save and deploy the binding. New members can now sign in with GitHub.
3. To revoke access, remove the username and deploy the updated list. Remove the binding to return to owner-only access. An empty value has the same effect.

The Worker checks the signed login against the current list on every application request, including assets and heartbeats. A removed member loses access on the next request. A denied heartbeat stops local capture. The remote task stops renewing its lease and the alarm initiates cleanup 60 seconds after the last successful heartbeat. Service delays can extend cleanup and charges. The browser may show an unconfirmed stop after access is revoked.

GitHub supplies the login at sign-in. A rename can go unnoticed for the remainder of a 12-hour session. Remove old logins promptly because another account may acquire a released name. Server tasks are scoped by numeric account ID. Browser history is shared within a browser profile, including after signing out.

All members can incur charges on the same translation project. There is no per-user quota. App access grants no control over the allowlist, deployment, repository or Cloudflare account.

## Identity boundaries

- The GitHub web flow uses a short-lived state cookie, PKCE and a fixed callback. The Worker uses the GitHub grant only to read the numeric user ID and login. It issues a 12-hour, host-only, HttpOnly session. **Sign out** in Settings clears the site's cookies. Local history remains in this browser. On a shared device, use a separate browser profile.
- The production release job can request a short-lived GitHub Actions OIDC token for the site's HTTPS origin. Its signed claims must match the owner and repository IDs, production environment, push event, main branch and release workflow. This identity can load the built site and health endpoint only. Pull-request verification receives no OIDC permission.
- Optional test clients use an independently signed HS256 JWT in the `TingYi-Test` authorization scheme. Use issuer `tingyi-test`, subject `test`, audience equal to the HTTPS origin, issued-at and expiry within five minutes. Keep the key in an owner-controlled secret store outside CI. This identity has separate records and can incur translation charges.
- Existing Cloudflare Access installations can retain their own Access policies, Worker bindings `ACCESS_ISSUER`, `ACCESS_AUD`, `ACCESS_EMAIL`, `HEALTH_CLIENT_ID`, `TEST_CLIENT_ID`, `SITE_HOST` and production secrets `HEALTH_ID` and `HEALTH_SECRET`. Leave both health secrets unset for GitHub mode. A GitHub-configured Worker never falls back to Access assertions.

## Free tier

Workers Free and SQLite Durable Objects have [usage limits](https://developers.cloudflare.com/workers/platform/limits/). Exhausting them can interrupt access, including cleanup requests. Keep provider-side idle protection in place. Worker limits do not cap audio service charges. GitHub login does not require Cloudflare Zero Trust, a payment method for that plan, or a paid Workers subscription.

## Release and recovery

The repository variable `TINGYI_RELEASE` must stay unset until the owner approves first publication. Once enabled with `true`, only a trusted push to main with passing checks can publish. The workflow pins third-party actions, serializes production deployments and refuses to publish a stale revision.

The release script takes the previous single-version deployment as the rollback target, runs Wrangler with existing bindings preserved, and checks version, HTML, assets, anonymous rejection and the health identity's limited permissions. No translation is started. On a failed health check with a known safe prior deployment, it attempts a rollback and verifies the prior version again. If version history is unavailable or a different release intervened, inspect the active deployment before changing traffic. Code rollback does not roll back Durable Object data, Access policy or secret rotation.

For a manual recovery by an authorized administrator, inspect the last known good deployment ID, confirm migration compatibility and use `wrangler rollback <version-id>`. Verify access controls, static resources, task cleanup and a normal stop on any already-active older page. Do not force-refresh an active page to resolve a stale asset.

## Local integration boundary

Ordinary development uses no service secrets. Supervised integration runs use a separate loopback process, an owner-only private state directory outside the working tree, and explicitly provided owner-only bindings. Use `tools/serve.mjs` with `--credentials`, `--profile`, `--state` and `--live` only in that environment. A private per-server session is required by the test browser. The read-only `--audit` mode reconciles already-stopped identities without starting agents. Run `node tools/usage.mjs <private-state-directory> [projected-minutes]` before a real test. Do not run multiple supervisors against one directory.
