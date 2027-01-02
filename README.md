# Fixl Artifact Hub • v0.4
A working local-first full-stack MVP for independently owned project artifacts, with employee and manager roles and a real authenticated MCP tool server.

## Quick start (Windows PowerShell / macOS / Linux)
Install **Node.js 24+** first. Extract the archive and open a terminal in this folder.

```sh
npm ci
npm run build
npm start
```

Visit http://127.0.0.1:5050. The first start creates `data/demo.sqlite`. Log in with the demo buttons (or the credentials below).

| Role | Email | Password |
|---|---|---|
| Manager | arjun@fixl.test | FixlDemo!2026 |
| Employee | harish@fixl.test | FixlDemo!2026 |

Other demo employee emails: narendra, tushar, deepak, chanchit, meera, ananya, ravi, isha @fixl.test. All demo accounts share the same local-only password. **Never deploy the demo database or credentials.** The seeded projects, figures and context references are illustrative, not verified project audits.

For development: run `npm run server` in one terminal and `npm run dev` in another. Open http://127.0.0.1:5173. The Vite proxy forwards /api to the backend.

## New in V0.4
- Email/password authentication now issues a signed **15-minute JWT** in an HttpOnly cookie, with a separate opaque refresh cookie and a fixed 24-hour server session. Refresh is automatic; no tokens in localStorage. Login revocation, password changes and user deactivation invalidate the server session.
- **Continue with Google** supports Google OpenID Connect authorization code flow with PKCE, state, nonce, Google's signing keys, verified email and optional Workspace domain restriction. Managers must create the account before Google sign-in; Google cannot create or elevate roles. The first verified Google subject is bound to the existing account.
- Google app login and Claude MCP connections are separate: the V0.3 Claude consent page still uses Fixl credentials. No Google access tokens are stored or used to connect Claude.
- Production now requires a persistent random `JWT_SECRET`; existing databases migrate additively. Legacy browser sessions require a new sign-in.
- See `docs/GOOGLE_JWT_SETUP.md` for configuration and tests. Live Google consent requires your own OAuth client configuration.

## New in V0.3
- **Simple mode:** default for employees; six ready-to-fill templates (daily work report, tracker, meeting notes, research, QA, client update), preview, save or submit, accessible project cards, plain-language Claude onboarding, simplified file viewing. Templates do not require an AI API key. 
- **Advanced mode:** original source/data panels, HTML/JSON editing, GitHub evidence and technical MCP configuration. Managers default to Advanced; both roles can switch anytime. Preferences are stored per user.
- **Multiple projects:** assign one employee to many projects independently. Choose View only, Contributor, Coordinator or custom checkboxes. Team shows each employee's project assignments and access levels. Backend guards direct REST and MCP calls; revoked memberships apply on subsequent authenticated requests.
- Existing V0.1/V0.2 SQLite databases upgrade in place (back up first): legacy memberships retain contributor permissions and content. Manager access remains organization-wide; publication remains manager-only.
- See `docs/WORKSPACE_MODES_AND_PERMISSIONS.md` for the user guide and access matrix.

## New in V0.2
- Per-user hosted OAuth server (authorization code, S256 PKCE, allowlisted callbacks, encrypted client registration, rotating refresh tokens, scoped access, connection revocation).
- GitHub repository branch registration, read-only commit evidence snapshots, signed push webhooks, optional durable scheduled evidence refresh.
- Built-in AI (no per-person setup): **Refine with AI** on each document (propose, review before/after, save as a labelled draft) and an in-app assistant, working with Anthropic or any OpenAI-compatible model, with keys, limits, usage and per-project switches under **AI settings**. See `docs/AI_ADMIN_GUIDE.md`.
- Version comments, in-app notification inbox, supporting file attachments carried into new versions, personal update request list, password-change session/token revocation.
- Docker/Compose, CI workflow, backup integrity check.

See docs/CLAUDE_CONNECTION_GUIDE.md and docs/DEPLOYMENT_AND_SECURITY.md for exact setup and remaining production gates.

## What works
- Manager: portfolio, project creation and employee assignment, context configuration, team accounts/deactivation, review queue, before/after comparison, change requests, approval and publication, history restore as a new draft.
- Bulk import: **Create artifact** opens straight on **Choose files / Choose a whole folder**, with no format to pick first. Any file type is accepted (up to 2 MB each, 100 files and 50 MB per import) and each file becomes its own draft.
  - **Converted to an HTML preview, original attached:** PDF (each page drawn as an image, so the look is identical and the text stays searchable), Word `.docx`, Excel `.xlsx/.xlsm/.xls/.ods` (one table per sheet, merged cells and number formats kept), Markdown, CSV/TSV, images, and any readable text or code (shown exactly as written). Pages use relative units (`em`, `%`) and fluid images and tables, so they scale with the preview width, and contain no scripts.
  - **Kept as they are:** `.html` files, and JSON shaped like a tracker (which becomes a tracker).
  - **No converter (for example `.pptx`, archives, audio):** imported as a draft with the original on its Attachments tab. A file whose conversion fails is imported the same way, with the reason shown.
  - Word conversion keeps structure (headings, lists, tables, emphasis, images) but not exact fonts, colours or page layout; Excel keeps values and merges but not cell colours; a long PDF is shrunk or cut to its first pages to fit the 2 MB page limit (the full file is attached).
  - Titles are editable in the review list; hidden files (.env, .git) and `node_modules` are never read; a retry only redoes the failures.
- Employee: assigned projects only, artifact import/creation, preview, source/data view, editable tracker drafts, review submission, version history, and manager feedback.
- Artifact types: structured JSON trackers, self-contained HTML and plain text/Markdown source. Download the original content and share a stable private artifact link; independent records persist on server restarts.
- HTML is displayed in an opaque-origin sandbox with scripts **disabled by default**. Trusted scripts can be enabled per preview with a warning. External resources, requests and forms are restricted by CSP, not a comprehensive hostile-code isolation guarantee (frame navigation is still possible). Do not enable scripts for untrusted artifacts. Arbitrary React/JSX builds and dependency bundling are not implemented.
- Immutable published history; submitted versions cannot be edited until a manager requests changes. Stale base versions require explicit rebase. Publishing updates the canonical artifact pointer atomically.
- Personal MCP tokens, 30-day expiration, revocation, bearer scopes limited to read/draft/submit. No AI publication tool. API role and project checks are enforced server-side.

## Connect Claude (local first)
1. Start the backend. Sign into Fixl as your own user.
2. Open **Advanced > Integrations**, create a personal token, and copy it immediately (the secret is not stored in plaintext).
3. Copy the displayed MCP JSON. Set an absolute path to `server/mcp-stdio.mjs`. Place it in your Claude client's supported local MCP configuration (Claude Code or Claude Desktop). The generated JSON is a local stdio server configuration; follow your client’s installation instructions. Keep the token private.
4. Example (PowerShell; replace the placeholders):
```powershell
claude mcp add --transport stdio -e FIXL_URL=http://127.0.0.1:5050 -e FIXL_TOKEN=YOUR_PERSONAL_TOKEN fixl-artifacts -- node "D:/Projects/fixl-artifact-hub/server/mcp-stdio.mjs"
```
5. In Claude, ask: "List my projects using Fixl Artifact Hub. Get the HEPHESTIA development tracker and its project context. Analyze my authorized repository or local folder, preserve existing data, and create a draft with source evidence. Ask before submitting it for review."
6. Claude executes tool calls against the running backend using your identity. Open Fixl, refresh the artifact, and inspect the draft. Submit it; a human manager reviews and publishes.

MCP tools: list_projects, list_artifacts, get_project_context, get_artifact, get_version, create_artifact, create_draft, update_draft, submit_for_review. The server also exposes a stateless Streamable HTTP endpoint POST /mcp using bearer tokens. Protocol was tested with the official JavaScript SDK client, not a live Claude account. Claude web remote connection needs a privately authorized HTTPS deployment and compatible auth setup (e.g. OAuth or supported API-key configuration). Do not expose this local demo on the internet.

The app does **not** use the Claude API or impersonate Claude. The "Copy prompt for Claude" action prepares a real instruction for your external MCP-enabled Claude client. Repository/folder values are references, not automatic cloud repository access. Claude must have independent authorized access (GitHub connector, Claude Code workspace, or equivalent). Scheduled GitHub evidence refresh is available and opt-in; no scheduled or autonomous AI inference or live provider calls are configured.

## Architecture
- Frontend React 19 + Vite, original responsive CSS and Lucide icons.
- Backend Node.js 24 + Express 5; versioned REST API.
- Database: built-in SQLite, relational tables and JSON content snapshots, foreign keys, WAL, transactional publication and restored history. It provides durable zero-service local installation; MongoDB migration is a future infrastructure decision.
- MCP: official @modelcontextprotocol/sdk, stdio bridge, HTTP transport, per-user OAuth authorization with PKCE and explicit consent for hosted environments.
- Sessions: signed HS256 access JWTs and opaque refresh credentials (hashed in DB), HTTP-only SameSite cookies, scrypt password hashes, basic login rate limiting. Role/member checks are enforced at API level. Integration tokens are scoped; manager tokens cannot review or publish.
- Data from tracker drafts never becomes the canonical version until approved. AI-supplied evidence references are not independently verified by the app.

## Non-demo setup
Create .env from .env.example, set DEMO_MODE=false, JWT_SECRET, ADMIN_EMAIL and unique ADMIN_PASSWORD (at least 12 chars), and run with a fresh production database path. The app binds to loopback by default. For an actual organization rollout, complete HTTPS/reverse-proxy configuration, secure cookie settings, SSO/password reset and policies, credential/secret management, authorization/security review, robust backup & restore, browser sandbox threat model, CI, QA, observability, and storage/availability planning. Do not reuse demo passwords or seed data. Back up a closed database (including WAL if necessary) or use a consistent SQLite backup strategy; do not copy a live database file alone.

## Test
```sh
npm test
npm run build
```
The API/DB tests create isolated databases, simulate employees and managers, check access rules, versioning, stale updates, HTML import, recovery, MCP listing/read/draft/submit, token scopes/revocation and persistence. A production build is generated locally. Hosted OAuth protocol behavior and stdio were tested locally. No deployment or live repository/Claude account testing has been performed. GitHub calls were tested with a mocked response.

## REST API map
| Method | Route | Access |
|---|---|---|
| POST | /api/login | Public |
| GET | /api/me, /api/projects, /api/artifacts, /api/activity | Authenticated, scoped |
| GET | /api/projects/:id | Assigned project |
| POST / PUT | /api/projects, /api/projects/:id | Manager |
| POST | /api/artifacts | Assigned project |
| GET | /api/artifacts/:id, /api/artifacts/:id/versions/:v | Scoped read |
| POST | /api/artifacts/:id/drafts | Assigned project |
| PUT | /api/artifacts/:id/versions/:v | Draft author |
| POST | /api/artifacts/:id/versions/:v/submit | Draft author |
| POST | /api/artifacts/:id/versions/:v/review | Manager session |
| POST | /api/artifacts/:id/versions/:v/restore | Manager session |
| GET | /api/reviews, /api/users | Manager session |
| POST / PATCH | /api/users, /api/users/:id | Manager session |
| GET / POST / DELETE | /api/tokens, /api/tokens/:id | Own session only |
| POST | /mcp | Scoped bearer token |

## Next phases
1. Deploy to a private HTTPS environment and complete actual Claude account OAuth/connector QA.
2. Configure read-only GitHub access and verify real repositories. A GitHub App installation credential provider is a future enhancement.
3. Additional artifact types, object storage for large files, comment mentions, and richer diffs.
4. Optional Anthropic API-powered AI jobs with review, budgets and evidence verification (requires separate API access).
5. Production SSO, security audit, backups and disaster recovery, availability, database scaling.
