# Protected deployment

The checked-in configuration contains no account identifiers, credentials, private service profiles or production domain. Standard browser previews have no live service. The release workflow is off until the owner provisions the following prerequisites.

## Production prerequisites

1. Prepare an owner-controlled Workers Free account and a single canonical workers.dev hostname. Enable Zero Trust Access for the entire Worker, including all routes. Do not enable Workers Builds. Keep version URLs disabled and keep other environments separate from live resources.
2. Set an exact email allowlist for the owner. Create separate Service Auth identities for integration tests and read-only health checks. Neither identity may be shared with the other. Never put client secrets in frontend code. Store integration credentials in the local OS keychain, not in repository or PR secrets.
3. Set production Worker Secrets directly through Cloudflare. Keep all values outside version control. Do not use client environment variables, build-time substitutions, or an application settings form for credentials.
4. Provision the SQLite Durable Object binding and its initial migration with the protected first release. The worker validates the canonical host and application JWT before serving static files or API requests. Anonymous, missing and mismatched claims must fail closed.
5. Protect main with PR-only changes, the required **Verify** check, no force pushes and no permission bypass. Limit deployment permissions to trusted code. Restrict the GitHub production environment to the main branch. Provision the initial branch and first protected deployment separately if there is no existing deployment to roll back to.

| Worker binding | Purpose |
|---|---|
| AGORA_APP_ID, AGORA_APP_CERTIFICATE | Dedicated live project credentials. The browser receives only the App ID and short client permissions |
| SERVICE_PROFILE | Server-only JSON supplied by the service operator. Use the approved service path, server-side feature properties, supported pairs and positive idle timeout. Keep this out of GitHub |
| ACCESS_ISSUER | Exact HTTPS team origin, without a trailing slash |
| ACCESS_AUD, ACCESS_EMAIL | Expected Access application audience and owner email |
| HEALTH_CLIENT_ID, TEST_CLIENT_ID | Distinct authorized service identity identifiers. Worker checks the signed claim |
| SITE_HOST | Canonical hostname only |
| ENABLE_AGENT | Set to `yes` only for an authorized live service |

Deployment uses the production GitHub Environment secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `HEALTH_ID` and `HEALTH_SECRET`. Set its `SITE_HOST` variable to the protected Worker hostname. Store neither Agora credential in GitHub. Scope the deployment API token to the required account and Worker operations. Deployment authority can alter code that reads Worker Secrets.

## Release and recovery

The repository variable `TINGYI_RELEASE` must stay unset until the owner approves first publication. Once enabled with `true`, only a trusted push to main with passing checks can publish. The workflow pins third-party actions, serializes production deployments and refuses to publish a stale revision.

The release script takes the previous single-version deployment as the rollback target, runs Wrangler with existing bindings preserved, and checks version, HTML, assets, anonymous rejection and the health identity's limited permissions. No translation is started. On a failed health check with a known safe prior deployment, it attempts a rollback and verifies the prior version again. If version history is unavailable or a different release intervened, inspect the active deployment before changing traffic. Code rollback does not roll back Durable Object data, Access policy or secret rotation.

For a manual recovery by an authorized administrator, inspect the last known good deployment ID, confirm migration compatibility and use `wrangler rollback <version-id>`. Verify access controls, static resources, task cleanup and a normal stop on any already-active older page. Do not force-refresh an active page to resolve a stale asset.

## Local integration boundary

Ordinary development uses no service secrets. Supervised integration runs use a separate loopback process, an owner-only private state directory outside the working tree, and explicitly provided owner-only bindings. Use `tools/serve.mjs` with `--credentials`, `--profile`, `--state` and `--live` only in that environment. A private per-server session is required by the test browser. The read-only `--audit` mode reconciles already-stopped identities without starting agents. Run `node tools/usage.mjs <private-state-directory> [projected-minutes]` before a real test. Do not run multiple supervisors against one directory.
