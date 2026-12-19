# V0.4 — JWT authentication and Google Sign-In

## Login options
- Local demo works immediately with the existing demo email/password. Google Sign-In is visible but disabled until configured.
- Managers pre-create the employee account using the person's actual verified Google/Gmail or Google Workspace email, assign their employee/manager role and project permissions. Existing approved users may then use Google or password. This is intentionally not open self-registration.
- Google authenticates the person, but Fixl's database is authoritative for roles, activity status, and permissions. First successful Google sign-in binds the immutable Google subject to that account. A different subject cannot take over the account. Workspace domain restriction, when configured, verifies the signed hd claim and matching email domain. Only Gmail or managed Workspace verified identities are allowed; arbitrary third-party email identities are not automatically linked.

## Configure Google on your own Google Cloud project
1. In Google Cloud Console / Google Auth Platform, configure Branding, Audience (internal for an eligible Workspace organization, or external with test users), and request only openid email profile.
2. Create an OAuth client of type **Web application** in Clients. Register the exact authorized redirect URI:
   - Local built app: http://localhost:5050/api/auth/google/callback
   - Development Vite front end if preferred: http://localhost:5173/api/auth/google/callback
   - Hosted: https://YOUR_DOMAIN/api/auth/google/callback
3. Use one canonical origin and callback; the sign-in button opens the configured origin, so the state cookie belongs to that same host. HTTP is allowed only for loopback. In production use HTTPS and SECURE_COOKIE=true.
4. Copy .env.example to .env. Generate an independent JWT signing secret with:
   ```sh
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```
5. Configure these variables privately:
   ```dotenv
   JWT_SECRET=64-random-hex-characters
   GOOGLE_CLIENT_ID=your-web-oauth-client-id.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=your-client-secret
   GOOGLE_REDIRECT_URI=http://localhost:5050/api/auth/google/callback
   # Optional mandatory Workspace domain for Google users:
   # GOOGLE_ALLOWED_DOMAIN=your-company-domain.com
   ```
   On production also set DEMO_MODE=false, ADMIN_EMAIL, ADMIN_PASSWORD, SECURE_COOKIE=true, ALLOWED_ORIGINS, real DB_PATH and the real HTTPS callback. PUBLIC_URL and OAUTH_ENCRYPTION_KEY relate specifically to hosted Claude MCP OAuth; they are independent from Google.
6. Start the server. Open the configured hostname. Sign in as manager with the existing Fixl password. Add the actual worker Google email and assign the correct role/projects. Sign out. Use Continue with Google to test that account.
7. Google Cloud may require audience/test-user or verification settings according to your actual application. Don't expose demo credentials or put the client secret into Vite variables.

Official documentation:
- https://developers.google.com/identity/openid-connect/openid-connect
- https://developers.google.com/identity/protocols/oauth2/web-server

## HTTP API and session behavior
| Method / route | Purpose |
|---|---|
| POST /api/login | Verify password, issue JWT and opaque refresh cookie |
| GET /api/auth/google/start | Create a ten-minute, one-time state/nonce/PKCE transaction and redirect to Google |
| GET /api/auth/google/callback | Validate state, exchange code, verify RS256 Google ID token and claims, resolve existing user, issue Fixl session |
| POST /api/auth/refresh | Issue new access JWT only with valid refresh cookie and active database session |
| GET /api/me | Validate JWT signature, claims, current account/session; return current role |
| POST /api/logout | Revoke session and clear both cookies |

Access JWTs are HS256 using the explicit jose dependency, 15-minute maximum lifetime, fixed issuer/audience/token purpose and user/session binding. The refresh credential is opaque, random, HttpOnly, SameSite=Strict; only its SHA-256 hash is stored. Refresh does not rotate the credential or extend the original 24-hour session; after 24 hours a new login is required. Authorization consults the database on every request, so deactivation, logout, password change and project permission removal take effect without waiting for the JWT to expire. Role and permissions are not trusted from a JWT payload. Secure cookies are mandatory for the real HTTPS environment. Never store the signing key in the browser or expose it in the ZIP.

Google state is bound to a short-lived HttpOnly SameSite=Lax cookie and consumed once. Server verifies signature using Google's fixed JWKS endpoint, RS256, issuer/audience, expiration/age, verified email, nonce, authorized party and optional domain. Server discards Google's access and ID token after validating. No Drive/Gmail scopes are requested.

Existing browser cookies from V0.3 are not accepted as access JWTs. Users sign in again. Database migration is additive; project permissions and artifacts remain intact. Existing MCP bearer tokens and Claude OAuth grant flows are independent from web JWT sessions. In the current version, Claude's remote connector consent screen continues to ask for Fixl email/password (Google application login does not itself log a person into Claude or create a Claude connector grant).

## What was tested
Mock Google provider with a generated RSA key and signed ID tokens; valid auth code exchange, PKCE, state replay, verified email, audience, nonce, invalid signature, unassigned user, domain, subject binding, account deactivation. JWT signature, expiry, audience, token purpose, refresh, revocation and manager/employee authorization verified locally. Google credentials and real Google accounts were not used; actual Google console setup and cloud deployment are still pending.
