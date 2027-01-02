# Proposal: AI built into Fixl Artifact Hub

**Status:** Phases 1–5 built (see section 12). Phase 6, scheduled jobs, is deferred.
**Goal:** Anyone who can open a document in Fixl can ask an AI to update or refine it, with nothing to install, connect or configure on their side, and without being tied to one AI provider.

---

## 1. Problem

Today, getting AI help on a document means connecting an outside tool, such as Claude Code or Claude on the web, to Fixl. That works for people who already use that tool, but it is not a solution for everyone else:

- It asks each person to set something up (a token, a sign-in, a command).
- Claude on the web cannot reach a Fixl running on a person's own computer, so it needs Fixl to be hosted first.
- It ties the feature to one vendor's client and to each person's own subscription.
- The experience lives outside Fixl, so Fixl cannot guide, limit or record what the AI does.

The need is simpler: **the AI should be part of the app.** A person opens a document, asks for a change, reviews it, and saves it.

## 2. What already exists

| Piece | State |
|---|---|
| In-app AI chat that can read documents, patch them, save drafts and submit for review (`server/chat.mjs`) | Built, but switched off. It needs `ANTHROPIC_API_KEY` on the server. |
| Provider support | Anthropic only. The model list is fixed in code and is older than the current Claude 5 family. |
| Targeted edits (`patch_artifact`: find and replace without resending the document) | Done, shared by the chat and the Claude connection. |
| Document tools in the Claude connection: search, read in pieces, recall, comments, restore, name a version | Done for the Claude connection. **Not yet available to the in-app chat.** |
| Safety rules: AI can only save drafts, never publish; a manager approves or the author publishes under existing rules | Done. |
| Per-person hourly limit, one chat at a time per person, input size cap | Done. |
| Sign-in connection for Claude Code (no token) | Done. Useful for people who already use Claude Code, but not the main answer. |

So the work is mostly **turning on, generalising and polishing** something that exists, not starting from nothing.

## 3. Options considered

| # | Option | Setup for each person | Works with any AI model? | Who pays | Notes |
|---|---|---|---|---|---|
| A | **Built-in assistant on a company key.** A "Refine with AI" panel on each document, using one key set once by the admin. | None | Starts with Claude | The company | Closest to what exists. |
| B | **Model-neutral layer under A.** One internal set of document tools, with an adapter per AI provider. | None | Yes | The company | One adapter for OpenAI-style APIs covers OpenAI, Azure, Gemini, Ollama, OpenRouter and similar. A local model keeps documents in-house. |
| C | **Each person brings their own key.** Pasted once in Settings and stored encrypted. | One paste | Yes | Each person | Fixl becomes responsible for safeguarding many personal keys. Costs are hard to see or cap centrally. |
| D | **"Refine this section."** Select text, type an instruction, see a before/after, click Save as draft. No agent involved. | None | Yes, including small and cheap models | The company | Cheap, predictable and easy to review. Best for wording, dates, formatting and clean-up. |
| E | **Scheduled AI jobs.** For example, update a tracker from GitHub activity every night, saved as a draft. | None | Yes | The company | Builds on the existing evidence worker. A person still approves. |
| F | **Connect an outside Claude client** (what was built last). | One-time sign-in | Claude only | Each person's own plan | Keep for people who already use Claude Code. Not the main route. |

## 4. Recommendation

**Build A + B + D together, add E later, keep F as an optional extra.**

- **A** removes all per-person setup.
- **B** means the model can change (Claude, OpenAI, Gemini, a local model) with a setting rather than a rewrite, and different projects can use different models.
- **D** gives a quick, low-risk way to ask for a small change, and it works well even with cheaper models.

## 5. How it would work for a person

1. Open a document and click **Refine with AI**.
2. Choose how to ask:
   - **Ask about the whole document** in a side panel (chat), or
   - **Select a section** and describe the change.
3. The AI proposes the change. The person sees a **before/after** view (the same line-by-line view used in version history).
4. The person accepts, adjusts or discards it.
5. Accepting **saves a draft**, labelled with the AI model that made it. From there the existing flow applies: edit, submit for review, manager approves, or the author publishes if the organisation allows it.

The AI never publishes, approves, deletes or shares anything.

## 6. Design

### 6.1 Model-neutral layer

```
Panel (browser)  ->  /api/ai  ->  Provider adapter  ->  AI service
                          |
                          +-> Document tools (read, search, patch, draft, comments, ...)
                              run as the signed-in person, so every existing
                              permission check still applies
```

- **One tool definition**, written once, used by every provider. Each adapter translates it into that provider's function-calling format.
- **Adapters:** Anthropic first (already present), then a generic OpenAI-compatible adapter. That single adapter reaches OpenAI, Azure OpenAI, Gemini's compatible endpoint, Ollama, vLLM, OpenRouter and gateway products such as LiteLLM.
- **Model choice** is an admin setting: a default for the organisation, optionally overridden per project. A "sensitive" project can be pinned to a local model.
- **Fallback:** if the chosen model fails or is rate-limited, optionally try a second one.

### 6.2 Working with large documents

Documents can be up to 2 MB, more than any model can read at once. The tools already handle this: search, read in pieces, and find-and-replace patches, so the AI sends only what changes. The in-app assistant gets the same tools.

### 6.3 Admin settings

A settings page for managers, replacing server file edits:

- Provider and API key (stored encrypted, never shown again after saving).
- Default model, and optional per-project model.
- Limits: messages per person per hour, maximum size per request, optional monthly budget.
- On/off per project.

### 6.4 Recording what the AI did

Each AI-made version records the model and the instruction, shown in version history ("Draft by Priya using Claude Sonnet, 'update the Q3 dates'"). This gives a trail for review and for later questions.

## 7. Safety and governance

| Concern | Control |
|---|---|
| AI changes something it should not | It can only save **drafts**. Nothing goes live without the existing review or publish step. |
| AI reaches documents the person cannot | Tools run **as the signed-in person**, so project membership, per-document sharing and permissions all apply. |
| Instructions hidden inside a document or file | Document text is treated as data, not commands. Actions with outside effect (submit for review) require a fresh confirmation in that turn. This is already built for the chat and must carry over to every provider. |
| Cost runs away | Per-person and per-organisation limits, request size caps, optional monthly budget, usage view for managers. |
| Documents leave the company | Admin chooses the provider. A local model keeps data in-house. Per-project switch to turn AI off or pin it to one model. |
| API key exposure | Stored encrypted on the server, never sent to the browser, never logged. |

## 8. Decisions needed

1. **Who pays?** One company key (A), or each person's own key (C)? *Recommendation: company key.*
2. **Can documents be sent to an outside AI service?** If not, a local model is required from the start and shapes the design.
3. **Which models first?** Claude, OpenAI, Gemini, a local model, or several?
4. **How should people ask?** Chat panel, "refine this section", or both? *Recommendation: both.*
5. **Budget rules:** per-person limits only, or an organisation-wide monthly cap as well?

## 9. Delivery plan

| Phase | What ships | Size |
|---|---|---|
| **1. Switch it on properly** | Update the model list; give the in-app assistant the new document tools (search, read in pieces, comments, restore); admin setting for the key and default model; tests with a fake provider. | Small |
| **2. "Refine with AI" panel** | Panel on each document with a before/after view and Save as draft; AI-made versions labelled with the model. | Medium |
| **3. Model-neutral layer** | Provider adapters (Anthropic plus OpenAI-compatible); per-project model; fallback. | Medium |
| **4. Refine a selection** | Select text, describe the change, preview, save as draft. | Medium |
| **5. Governance** | Usage view, budgets, per-project on/off, local-model option. | Small to medium |
| **6. Scheduled jobs** | Nightly or on-demand AI updates from GitHub evidence, saved as drafts. | Medium |

Phases 1 and 2 are enough to give people a working "ask the AI" experience; later phases add choice and control.

## 10. Risks and open points

- **Model quality varies.** Smaller or local models may follow tool instructions less reliably. The "refine this section" flow (option D) is the most forgiving and works as a fallback.
- **Provider differences.** Tool-calling formats, limits and streaming behave differently. Each adapter needs its own tests, and any claim of "works with model X" should be verified with that model before it is advertised.
- **Model names change often.** The model list should be configurable and checked against each provider's current documentation when set up, not hard-coded.
- **Binary and converted files.** Documents imported from PDF or Word are stored as large HTML pages with page images. The AI can edit text in them but cannot meaningfully restyle page images. The original file stays attached.
- **Real-browser testing.** The new panel will need a pass in a real browser before release. Earlier work in this project was verified by automated tests but not on screen.

## 11. Out of scope for now

- The AI publishing or approving on its own.
- Training or fine-tuning on company documents.
- Voice input and image generation.
- Hosting Fixl on the public internet (needed for Claude on the web, separate from this proposal).

---

## 12. What was built, and where it differs from this proposal

Decision taken: **go with the recommendation (A + B + D, company key, chat panel and refine-a-passage both).** See [AI_ADMIN_GUIDE.md](AI_ADMIN_GUIDE.md) for setup.

| Phase | Result |
|---|---|
| 1. Switch it on properly | Done. The assistant now has search, read-in-pieces, comments, restore and name-a-version. Large documents reach the model as a preview. Models and keys are set in the app (AI settings), not in server files. The model list is editable; the defaults are suggestions to check against each provider's documentation. |
| 2. "Refine with AI" panel | Done. On every document you can edit: describe the change, review a before/after, keep or drop each change, **Save as draft**. AI-made versions show **AI-assisted · model** and the request in version history. |
| 3. Model-neutral layer | Done. One tool set and one loop; adapters for Anthropic and for any OpenAI-compatible service. Default model, backup model, and per-project pinned model. |
| 4. Refine a selection | Done in a simple form: paste the passage into "Only change one passage" and the AI may change nothing outside it. Selecting text directly in the page preview is not possible because previews run in an isolated frame. |
| 5. Governance | Done. Usage by person and model, per-person hourly limit, optional monthly token budget, per-project on/off, pinning a project to one (for example local) model. |
| 6. Scheduled jobs | **Not built**, as the recommendation said "later". It needs a decision first: a job with no one signed in must act as someone, so it would need a stored identity with its own permissions. |

Differences and limits worth knowing:

- **The chat assistant saves drafts directly** (it is an agent with tools); the person reviews the draft afterwards in version history, where it is labelled and can be compared or deleted. **Refine** is the review-before-saving path. The AI never publishes in either.
- **Budget is in tokens, not money.** Prices differ by service and change; Fixl does not guess them.
- **Pinned projects:** documents in a pinned project are only sent to that model, and the backup model is never used for them.
- **Prompts are stored with AI-made versions** (first 500 characters) and are visible to anyone who can see that version.
- **Not verified against live services.** The adapters are tested against local stand-ins that follow Anthropic's and OpenAI's documented formats, and the screens are tested in a real browser with a stand-in model. No real provider key was used. Use **Test connection** in AI settings with your real key and model names before relying on any provider, especially Gemini and local models, whose tool-calling support varies.
