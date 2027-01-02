# Deployment and security checklist — pilot, not production certification

## Upgrade V0.1
Back up the existing SQLite database before upgrading. Extract V0.4 into a new directory, carry forward the existing .env (without publishing it) and point DB_PATH at a backed-up copy of the existing database. Additive migrations create OAuth, evidence, notification, schedule and attachment tables. Source archive has no live DB, tokens or credentials. Do not overwrite production with the demo database.

## Local development
npm ci
npm run build
npm start

## Hosting (planning only; no deployment performed)
Single Node 24 process with persistent SQLite volume. For a first internal pilot, a single company-managed VM is sufficient; exact sizing and exposure need a review. TLS reverse proxy terminates HTTPS, forwards to port 5050 over loopback (or private container network), and must not log bearer tokens or credentials. Restrict admin access and configure proxy/trusted source settings carefully. Public webhook and MCP endpoints require reachable HTTPS but authenticated authorization and narrow scopes. Do not bind the demo to a remote address.

Create .env in private storage (see .env.example):
- DEMO_MODE=false
- ADMIN_EMAIL=<real manager email>
- ADMIN_PASSWORD=<unique initial password, at least 12 characters>
- SECURE_COOKIE=true for HTTPS
- PUBLIC_URL=<actual HTTPS origin>
- OAUTH_ENCRYPTION_KEY=<64 hexadecimal chars>
- OAUTH_REDIRECT_URIS=https://claude.ai/api/mcp/auth_callback
- ALLOWED_ORIGINS=<actual HTTPS origin>
- TRUST_PROXY=<only the trusted proxy address/subnet, or a hop count such as 1; do not set broad trust>. Behind a proxy, leaving this unset makes every visitor share one IP, so the login rate limit locks everyone out together.
- CHAT_MESSAGES_PER_HOUR=<per-user in-app AI allowance, default 30; managers can change it under AI settings>
- AI_SETTINGS_KEY=<64 random hex characters; encrypts AI provider keys saved under AI settings. Keep it with your other secrets; if it changes, saved keys must be re-entered>
- DB_PATH=<persistent data path>

Use Dockerfile/compose.yaml or Node directly. Compose binds 5050 to host loopback only; the proxy must be configured separately. Docker/Compose definitions are supplied but were not run in this environment. Do not deploy without confirming secrets, volumes, TLS, proxy IP/rate-limit behavior and a recovery exercise. CI workflow is supplied but has not run on a GitHub repository.

## Private GitHub evidence
Create a narrowly scoped fine-grained token or installation token authorized for selected repositories and read-only Contents permission. Keep the token server-side. A GitHub App installation/refresh provider can replace static tokens later; this release does not implement GitHub App onboarding or token refresh.
- GITHUB_TOKEN=<secret>
- GITHUB_ALLOWED_REPOS=owner/frontend,owner/backend
- GITHUB_WEBHOOK_SECRET=<unique random secret>
- EVIDENCE_WORKER=true (optional; only enable after configuring token and allowed repos)

Manager: project > Repository evidence > Link repository; supply exact owner, repo name and branch. Refresh evidence; test access, branch and actual commit SHAs in GitHub. A disabled repository retains prior snapshots. The backend never follows arbitrary GitHub destinations and does not expose credentials. All assigned users can view saved project evidence; authorize and scope repositories accordingly. Saved evidence jobs run in the single app process with durable next-run/last-result fields, and are limited to five due jobs per minute. Set cadence 15 minutes or longer. On push, signed webhook can make an enabled schedule due sooner. Register GitHub webhook /webhooks/github with application/json push events and exactly the server secret. HMAC and delivery id checks are implemented. No AI call runs automatically and no tracker is auto-published. No external requests have been made to your real GitHub repositories by this implementation/test suite.

## Backup and restore
Use a consistent SQLite copy:
    npm run backup -- data/production.sqlite backups/artifacts-YYYYMMDD.sqlite
The script runs VACUUM INTO a new destination and PRAGMA integrity_check against the copy. It refuses to overwrite backups. Protect backups (contain project contents and credential hashes); encrypt at rest, restrict access, store off-host, and retain copies per company policy. Back up the OAuth registration-encryption key separately in a secure secret vault. Backup execution was tested locally; offsite replication and full incident recovery are not configured.
Restore: stop application, isolate the damaged database, verify backup integrity, place a copy in the configured DB_PATH, remove stale WAL/SHM only after ensuring old DB is stopped/archived, restart; verify login, projects, attachments and published version pointers. Revocation/credential state also rolls back with a database restore; rotate integration credentials and reauthorize sessions. Exercise with a disposable copy before real deployment.

## Security gates still open
- HTTPS production and actual Claude web OAuth end-to-end; security review of authorization server and client compatibility.
- External SSO/MFA and password reset/recovery, email invitations and policy controls (password change is implemented).
- Managed database/object storage for scaling, virus/malware analysis of attachments, more rigorous HTML sandbox and rendering isolation, network controls; arbitrary React execution is deliberately unsupported.
- Production-grade observability, request rate limits and secret rotation, dependency scanning, auditing, retention, incident response, backups and offsite restore tests.
- Automated AI jobs require independently authorized API credentials, budget/rate limits, retries, evidence checks and manager approval. Existing Claude chat subscription does not provide unattended server-side execution as implemented here.
- Manual and automated tests verify intended application logic and local protocol behavior; this does not establish production security.

## V0.4 JWT and Google login
Set a persistent 32-byte hexadecimal JWT_SECRET before launching non-demo mode. Use HTTPS, secure cookies and a company-controlled origin. Configure Google separately using GOOGLE_JWT_SETUP.md. Keep Google client secret and JWT signing key out of the frontend, Git, screenshots and logs. Legacy sessions require a new sign-in after upgrade.
