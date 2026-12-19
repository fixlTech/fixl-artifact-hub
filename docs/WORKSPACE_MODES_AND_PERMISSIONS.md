# V0.3 — Simple and Advanced workspaces

## For every employee
1. Sign in with your Fixl account. Simple opens by default for employees.
2. Select a project, or choose one of six templates on My workspace. The project selector contains only projects where you can create artifacts.
3. Complete the friendly fields. Preview, then Save draft or Save & submit (if granted). All artifacts belong to one project; the same employee may work in many projects. 
4. Open a saved file to see the current version, version history, comments, and attachments. HTML editing requires Advanced or an authorized Claude integration; scripts are off by default in previews.
5. Use Simple / Advanced at the top. It remembers your choice in the database and does not alter permissions. Advanced is for technical editing, data, repository evidence and local MCP setup.
6. In Simple, Connect Claude explains one-time connection. Once your administrator configures the real HTTPS OAuth endpoint, add it in Claude and authorize with your Fixl credentials. Local developer testing is in Advanced > Integrations. Return to a saved file, describe the requested change, copy the instruction and run it in your already-connected Claude client. Claude can read authorized data, create new drafts and submit only when allowed. Review results in Fixl. No shared Claude password or direct model/API billing is required for this external connector workflow.

Templates generate a structured tracker or plain-text document from entered fields, not AI-generated research. No direct in-app Claude inference and no live Claude connection has been configured or tested. HTML, JSON and text imports remain available. Uploaded file contents and saved versions persist independently of the external AI service.

## For the manager
Go to a project's Settings. Assign employees by checkbox, choose a preset or enable individual actions. The same employee may have different permissions in each project. Team lists current assignments; click an employee's project chip to edit that project's access. Uncheck an employee to revoke membership. Manager authorization remains organization-wide; Simple and Advanced affect display only.

Example:
| Employee | HEPHESTIA | NEITH | TMA |
|---|---|---|---|
| Harish | Contributor | View only | Custom |
| Narendra | Not assigned | Coordinator | Not assigned |

## Permission matrix
| Capability | View only | Contributor | Coordinator | Manager |
|---|---|---|---|---|
| Read published & own visible versions | Yes | Yes | Yes | Yes |
| Create artifacts / initial draft | No | Yes | Yes | Yes |
| Edit own draft / create a new version | No | Yes | Yes | Yes |
| Submit own draft | No | Yes | Yes | Yes |
| Add comments | No | Yes | Yes | Yes |
| Read linked repository evidence | No | Yes | Yes | Yes |
| Refresh linked repository snapshots | No | Yes | Yes | Yes |
| Edit project context references | No | No | Yes | Yes |
| Manage assignments, linked repositories / schedules | No | No | No | Yes |
| Approve, publish, restore | No | No | No | Human manager session |

Custom allows seven action flags above. Refresh requires readEvidence. Membership grants access to published artifacts and the employee's own otherwise-visible versions; not other employees' private drafts. Creation grants initial draft creation, not editing existing drafts. Submit and edit are independent. Attachment mutation requires edit permission and an owned editable draft. Context edit allows reference changes, not project membership or repository credentials. Repository references are omitted from project context for users who cannot read evidence or edit references; artifact bodies and historical evidence are intentionally preserved as stored, so do not embed sensitive repository data in broadly readable artifacts. Membership removal prevents future access; already copied/exported data cannot be recalled.

## REST and database
- PATCH /api/me/preferences { workspaceMode: "simple" | "advanced" } (session only)
- PATCH /api/projects/:id/context { context: [...] } (manageContext)
- POST /api/projects or PUT /api/projects/:id: manager may include memberPermissions keyed by assigned employee ID, each with seven booleans (see server/permissions.mjs). Omission preserves previous assignment permissions or assigns contributor to a new member.
- GET /api/projects and artifact detail return effective permissions; only managers receive full assignment/permissions matrix.
- SQLite schema migrations add users.workspace_mode and members.permissions. Back up database before upgrading. The migration is additive and preserves version rows.
- Existing session, bearer and OAuth clients are authorized at request time, so settings take effect without issuing a replacement token. UI refreshes periodically. Screens may briefly show stale controls; server rejects denied requests. External Claude clients cannot publish even when using a manager token.
