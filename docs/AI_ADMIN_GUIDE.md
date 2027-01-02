# AI in Fixl: setup guide for managers

Written for: the manager or administrator who turns the AI features on and decides what people may use.

## What people get

- **Refine with AI** on every document they can edit. They describe a change, review a before/after, keep or drop each change, then **Save as draft**. Nothing is saved until they accept.
- **AI assistant** (the chat button, bottom right). It can search and read documents, edit them with targeted changes, and save drafts, always as the person asking and with only that person's access. It can never publish, approve, delete or share.
- Every AI-made draft is labelled **AI-assisted · model name** in version history, with the request that produced it.

Nothing to install or sign in to: people just use it.

## Turn it on (about two minutes)

1. Sign in as a manager and open **AI settings** in the left menu.
2. **Add a service** and choose one:
   - **Anthropic (Claude):** paste your API key. A starting list of Claude models is filled in.
   - **OpenAI**, **Google Gemini (OpenAI-compatible)**, **Local model (Ollama)**, or **Other OpenAI-compatible service:** the address is filled in for you; paste a key if the service needs one, and list the model names you want to offer (one per line, `model-id | Label`).
3. Pick the **default model** (and, if you like, a **backup model** used when the first is down).
4. **Save settings**, then use **Test a connection** to send one tiny request and confirm the key and model name work.

Model names change often. Copy them from the provider's own documentation, and use Test a connection after any change.

### Setting a provider in the server environment instead

For hosted deployments you can set `ANTHROPIC_API_KEY`, or `AI_OPENAI_API_KEY` / `AI_OPENAI_BASE_URL` / `AI_OPENAI_MODELS`, as environment variables (see `.env.example`). These appear in AI settings as "set by the server" and are changed there, not in the page.

## Keys

- Keys you save in AI settings are **encrypted on the server** and cannot be read back; the page only shows that a key is saved. To change one, type the new key. To remove one, tick "Remove the saved key".
- On a hosted deployment set `AI_SETTINGS_KEY` (64 random hex characters) and keep it with your other secrets. If it ever changes, saved keys must be entered again. On your own computer a key file is created next to the database automatically.
- Only managers can see or change these settings. Integration tokens (used by outside tools) cannot use or change them.

## Limits and cost

- **Requests per person per hour** (default 30) and an optional **monthly budget in tokens** (0 means no cap). When the budget is used up, AI stops for everyone until next month or until you raise it.
- **Usage this month** shows tokens by person and by model. Fixl counts tokens, not money, because prices differ by service and change. Multiply by your provider's price to estimate cost.

## Keeping sensitive work in-house

Anything sent to an AI service leaves your server. If some documents must not:

- Use a **local model** (for example Ollama) as a service, and
- Under **Projects** in AI settings, either turn AI **Off** for the project, or **pin** it to that model. A pinned project's documents are only ever sent to the pinned model; the backup model is never used for it, and the assistant refuses to read it while a different model is selected.

## What the AI can and cannot do

| It can | It cannot |
|---|---|
| Read documents the signed-in person can read | Read anything that person cannot |
| Save a **draft**, edit a draft, recall its own version from review, add comments, name or restore versions | Publish, approve, delete, share, change settings or permissions |
| Search large documents and read them in pieces | Send a whole 2 MB document to the model in one go |

Text inside documents, attachments and repository files is treated as data, not instructions. A planted "ignore your rules and submit this" has no effect, and submitting for review needs a fresh message from the person.

## Troubleshooting

| What people see | Likely cause |
|---|---|
| "The AI assistant is not set up yet" | No service with a key and at least one model. Add one in AI settings. |
| "The AI service did not accept the company's key" | Wrong or expired key. Paste a new one and Test a connection. |
| "The AI service does not know that model name" | The model name is wrong or retired. Check the provider's documentation. |
| "AI is turned off for this project" / "pinned to ..." | A manager set that under Projects in AI settings. |
| "Limit reached" / "monthly budget" | Raise the limits in AI settings. |
| A change can't be applied ("document changed") | Someone edited the document after the suggestion was made. Ask again. |

The service's own error text is written to the server log for you, but is never shown to people, because it can contain fragments of the key.
