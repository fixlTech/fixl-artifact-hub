# V0.4 local verification — Fixl Artifact Hub
December 19, 2026

- Production Vite build: PASS.
- Node backend: 25 tests passed, 0 failed (19 previous tests plus six JWT/Google suites).
- JWT: signed HS256 access JWT in HttpOnly cookie, independent opaque refresh credential, 15-minute expiration, issuer/audience/scope validation, forged/mismatched/expired token rejection, fixed session lifetime, direct API roles, refresh, logout, deactivation. Password change revocation covered by V0.2 regression.
- Google OIDC: **mock provider only**. Generated RSA key and signed mock ID tokens. Verified actual backend authorization-code request, PKCE challenge/verifier, one-time state, nonce, ID token signature, verified email, subject binding, audience, domain, missing membership and inactive account denial. No real Google credentials or account used.
- Browser (Chromium): 5 scripts passed. browser_auth (JWT cookie, automatic refresh, sign-out and not-configured Google button, desktop/mobile width); browser_smoke (draft/review/publish/tokens); browser_next (collaboration/evidence); browser_modes (Simple/Advanced, project permissions, mobile); browser_google_start (configured sign-in button initiates actual local backend redirect, intercepted before navigating external provider).
- Existing SQLite content and membership compatibility retained with additive Google subject migration. V0.2 migration regression passes. Existing Claude MCP stdio/HTTP, OAuth, and repository evidence tests pass.
- Dependency lock npm ci --dry-run --offline --ignore-scripts: PASS.

## Not verified
Actual Google Cloud project/client setup, live provider consent or real Google ID token, real Google/Claude accounts, actual private GitHub access, deployed HTTPS, security penetration test, production scale, remote backups/restore, GitHub CI or Docker image deployment. Refresh credential is fixed for its 24-hour server session, not rolling/rotating. The remote Claude connector consent UI still uses Fixl email/password, independent of Google application authentication. This is a locally tested MVP, not production certification.

## Reproduce
npm ci
npm test
npm run build

Install Python Playwright and Chromium. Start a fresh local demo database for each browser script (do not use a real database). CHROMIUM_PATH may be set to a local Chromium executable. For browser_google_start.py additionally configure mock-only GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REDIRECT_URI matching the local app origin; this script inspects a real backend redirect but prevents navigation to Google.
