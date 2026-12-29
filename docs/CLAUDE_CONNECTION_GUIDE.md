# Connect existing Claude accounts to Fixl Artifact Hub

## Which approach?
Use local stdio first for developers, and central HTTPS OAuth for ten employees. Existing paid Claude accounts can use the connector through their own Claude clients; the app does not store Claude passwords, cookies, or OAuth credentials for Claude itself. Fixl issues its own credentials and controls its own data. A Claude API key is not necessary for this interactive MCP workflow. Direct in-app or scheduled autonomous model execution is different and would require provider API access and applicable billing.

### A. Claude Code / local stdio (recommended initial pilot)
1. Extract the project on the developer's workstation. Install Node 24+ and run npm ci, npm run build, npm start. Run the Claude Code client authenticated with the employee's own Claude account.
2. Open http://127.0.0.1:5050; sign into Fixl. In Integrations, create a personal token, then copy it once.
3. The personal token is only for Fixl. Configure the local stdio server in Claude Code. In PowerShell (replace actual file path and token):
   
~~~powershell
claude mcp add --scope user --env FIXL_URL=http://127.0.0.1:5050 --env FIXL_TOKEN=YOUR_PERSONAL_TOKEN --transport stdio fixl-artifacts -- node "D:/Projects/fixl-artifact-hub/server/mcp-stdio.mjs"
claude mcp list
~~~

For a central backend replace FIXL_URL with its actual HTTPS origin, retaining the local bridge file on the developer PC. Use separate tokens for separate individuals. Avoid placing a token in shared project configuration or source control; the CLI stores configuration locally. The JSON shown in Fixl Integrations also supports a local stdio configuration in compatible Claude Desktop clients. Do not give access to untrusted repositories or files.

4. In Claude Code, check /mcp, authorize the tools you trust, and ask it to call get_my_identity and list_projects.
5. A suitable instruction:

"Use Fixl tools to identify my account and retrieve the HEPHESTIA project context, its tracker and saved repository evidence. Analyze only my authorized repository checkout or GitHub connection. Preserve unchanged data, don't invent completion percentages, cite commits and QA evidence. Create a draft from the current published version. Show a summary and ask me before submitting for manager review."

6. Back in Fixl, open the artifact, refresh version history and inspect the draft. Submit manually or tell Claude to submit after review. Manager signs in separately, reviews and publishes.

#### Quick start in Claude Code or the VS Code extension (no token, nothing to install)
The repository contains `.mcp.json`, and a Fixl server running on your own computer switches its sign-in connection on by itself. So:
1. Start Fixl (`npm start`, or `npm run server`).
2. Open the project folder in Claude Code or the VS Code extension and approve the `fixl-artifacts` server when asked.
3. Run `/mcp`, choose `fixl-artifacts` and select **Authenticate**. A browser tab opens on Fixl. If you are already signed in to Fixl you click **Authorize**; otherwise you sign in with your Fixl email and password. Your Claude password is never involved.

That is all. Claude refreshes the connection on its own, and each person's connection is separate. To disconnect, use Integrations in Fixl. Outside this folder, run once: `claude mcp add --transport http fixl-artifacts http://127.0.0.1:5050/mcp`.

How it works: Claude Code finds the sign-in details from the server, registers itself, and receives the result on a short-lived local port on your own computer (the standard way desktop apps sign in). The signing key is created once and stored in `data/oauth.key` next to the database; set `OAUTH_LOCAL=false` to turn the local connection off. The personal token under Integrations still works for scripts and clients that cannot sign in.

#### What Claude can do
| Need | Tools |
|---|---|
| Find and read | `list_projects`, `list_artifacts`, `get_artifact`, `get_version`, `read_content`, `search_content` |
| Edit | `patch_artifact` (exact find/replace on HTML or text, without resending the document), `create_draft`, `update_draft` (trackers, or a full rewrite) |
| Review loop | `submit_for_review`, `recall_submission`, `list_comments`, `add_comment`; the reviewer's note is in `get_version` |
| History | `restore_version` (makes a new draft), `name_version` |

Documents can be up to 2 MB, more than Claude can hold, so `get_artifact` and `get_version` return a preview of a large HTML or text document. Page through it with `read_content`, locate text with `search_content`, and change it with `patch_artifact`. Write tools reply with the size of what was saved, not a copy of it. Trackers are always returned whole because every row is needed to edit one.

Claude works with the same access as the person whose token it uses, including documents shared with them by email. It can never publish, approve, delete, share or manage tokens: publishing needs a person signed in to the web app.

### B. Claude web and organization OAuth (after HTTPS rollout)
**This is the intended workflow for all ten employees.** Hosted OAuth is implemented and tested with a local MCP SDK client and simulated consent. It has not been validated against an actual Claude web account or deployed.

Administrator:
1. Deploy a non-demo Fixl instance using a real company-controlled HTTPS origin. See DEPLOYMENT_AND_SECURITY.md. Generate an independent 32-byte key for encrypted OAuth registration information:
   
~~~sh
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
~~~

Store the key as OAUTH_ENCRYPTION_KEY in the host secret store. Never share it in chat or source control. Configure PUBLIC_URL=https://your-actual-domain, SECURE_COOKIE=true, DEMO_MODE=false, and OAUTH_REDIRECT_URIS=https://claude.ai/api/mcp/auth_callback. Keep the key stable; rotating it needs planned reconnection. The service publishes authorization metadata and a protected-resource metadata endpoint, and expects authorization-code S256 PKCE. Dynamic registration accepts only explicitly allowlisted redirect URIs, public clients or client_secret_post.

2. Verify public HTTPS reachability and metadata:
   - https://YOUR_DOMAIN/.well-known/oauth-authorization-server
   - https://YOUR_DOMAIN/.well-known/oauth-protected-resource/mcp
   - https://YOUR_DOMAIN/mcp (POST with proper MCP client and authorization; unauthenticated POST returns 401 and metadata challenge)
3. Create each employee's real Fixl account, assign projects and have them set unique passwords. Do not use demo accounts or a shared manager token.
4. Sign in to Claude with your organization owner role if on a Team or Enterprise plan. Organization settings > Connectors > Add > Custom > Web. For eligible individual accounts use Customize > Connectors > Add custom connector.
5. Enter the exact remote endpoint: https://YOUR_DOMAIN/mcp. Select OAuth and dynamic client registration where the client supports it. Verify callback URI and follow Claude's prompts. Claude's UI/available registration methods may vary by account. If registration is not offered or fails, inspect metadata and callback/registration settings; do not loosen the callback allowlist or substitute a shared manager key. A Claude Code pilot using scoped local tokens is the fallback.
6. Every employee enables the connector in their own Claude account, then signs in on the Fixl consent page using **Fixl credentials** and accepts the scoped connection. This is not a request for a Claude password.
7. Ask each account to call get_my_identity and list_projects. Verify Harish cannot see NEITH unless authorized, Narendra cannot see HEPHESTIA unless assigned, and an employee cannot publish. Manager may view all projects but even manager integration tokens cannot publish; publication requires a human session.
8. Revoke a connection in Fixl Integrations, or disconnect from Claude. Fixl grant revocation invalidates its access and refresh tokens. Account deactivation/password change revokes existing tokens. Fixl grants have a 30-day absolute lifetime and access tokens expire after at most one hour; refreshed tokens rotate.

For an eligible individual account that supports custom API-key connectors, the personal Fixl token may also be usable as Authorization: Bearer against the hosted /mcp endpoint. Do not use a shared organization connector key; per-user OAuth is the intended hosted arrangement.

Claude Code and the VS Code extension connect to a hosted Fixl the same way, with no token: `claude mcp add --transport http fixl-artifacts https://YOUR_DOMAIN/mcp`, then `/mcp` and **Authenticate**. They receive the result on a loopback address on the person's own computer, which Fixl accepts on any port by default. Set `OAUTH_ALLOW_LOOPBACK=false` to allow only the addresses in `OAUTH_REDIRECT_URIS`, which also stops Claude Code from connecting.

A person already signed in to Fixl in their browser approves with one click, which also covers accounts that sign in with Google and have no password. Connections last up to 30 days and renew themselves while in use.

## What is sent to Claude?
- Assigned project references and artifact content, including published versions and visible drafts.
- Saved GitHub REST commit metadata when authorized and requested.
- The draft payload and instructions you deliberately submit.
- NOT server GitHub credentials, password hashes, OAuth encryption keys, or other users' session secrets.

Claude operates on data exposed through MCP tools; external AI handling is subject to your Claude subscription and organization policies. Repo names and local paths do not grant access. Claude must independently have authorized code access. The server's read-only GitHub evidence snapshots provide commit metadata, not a source-code audit or QA result.

## Troubleshooting
- Connection refused: backend must be running; Claude web cannot use your PC localhost without a supported secure connectivity mechanism.
- 401: login, replace expired/revoked token, or reauthorize OAuth.
- 403: verify the Fixl account, membership, integration scope, and configured GitHub allowlist. Publishing is deliberately unavailable via MCP.
- 409: published artifact changed; read new baseline and rebase your draft.
- OAuth redirect error: verify exact host/callback, HTTPS, OAUTH_ENCRYPTION_KEY, provider registration and metadata.
- No repository evidence: manager must link branch, and server admin must configure approved GitHub credentials before refresh.
- MCP tool discovery: check Claude Code /mcp, confirm client path and npm dependencies are installed. Don't send secrets to logs or chat.
