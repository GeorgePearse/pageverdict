# Pageverdict

Review an HTML document with people and coding agents. Click a paragraph or table cell, discuss a change in a thread, and let the owner accept or reject each suggestion. Export the resulting HTML or download an earlier version.

![Browser review with a proposed date change and an open comment](docs/review.png)

## Try it locally

Use Node.js 24 or newer.

```sh
npm ci
npm run demo
```

Open [localhost:3000](http://127.0.0.1:3000). The demo starts as the owner with a sample field guide, a comment and a proposed change. Sign out and enter `reviewer`, `agent` or `owner` to try another role. The demo uses an in-memory database, binds to loopback and has public credentials. Keep it local.

## Review your own page

```sh
export OWNER_TOKEN=$(openssl rand -hex 32)
export REVIEWER_TOKEN=$(openssl rand -hex 32)
export AGENT_TOKEN=$(openssl rand -hex 32)
export PAGE_FILE="$PWD/example.html"
export DATA_DIR="$PWD/data"
npm start
```

Save the tokens in a secret manager. Open the same URL and sign in with the appropriate token. The browser keeps the token in session storage until sign-out or tab closure. Each role shares one identity. Reviewers and agents can read the entire source and history, comment, reply and propose edits. Only the owner can accept, reject or resolve. Refresh to see other people's work.

One process serves **one document**. The first start seeds SQLite from `PAGE_FILE`. A restart preserves reviews. Use a new data directory for a different document. Each action stores a snapshot, so plan disk space and backup retention accordingly. SQLite contains document text and comments in plaintext.

## How the diff works

Try changing “early October” to “late October” in a copy of the example. Paste the copy into **Compare** or run the CLI.

```sh
sed 's/early October/late October/' example.html > /tmp/candidate.html
node cli.js diff example.html /tmp/candidate.html
```

1. Match reviewable blocks by `data-review-id` or `id` and tag. Give paragraphs and table cells stable IDs when generating HTML.
2. Match remaining unique identical text of the same tag, including moved blocks. For one isolated unkeyed rewrite between matched boundaries, require substantial vocabulary overlap.
3. Show ambiguous blocks separately. Optional model hints can pair them, with one source and one target per match.
4. Derive replacement text from the candidate. Apply approved edits to the original text node by source offset. Reparse and check the resulting block texts before saving. Other proposals on that block become stale.
5. Compare the candidate against the original with all proposed text changes applied. If any source differs, flag **source review required** and show the remaining changed lines. An accepted text edit never imports the candidate's CSS, scripts or structural changes.

The static preview uses a restricted tag set, inline styles and a script-disabled sandbox. External resources are blocked. Images become placeholders. Embedded stylesheets, custom components, SVG and interactive behavior may render differently or be omitted. The original **export** retains original markup, including scripts. Inspect untrusted exports before opening them. This is a text review tool, not a pixel comparison engine.

The first version supports nonempty replacements within a single text node. Cross-tag changes, added or removed blocks, reordering and layout edits need source review outside the application. Limits include 2 million input characters, 5,000 blocks, 12,000 characters per editable block and a 5 MB HTTP request. Split large sites into pages or sections.

## Optional language or vision model alignment

The default comparison is local. There is no model call from the server. To use an OpenAI-compatible chat completions endpoint, set its **full** URL and model name in your CLI environment. Set `ALIGN_TOKEN` only if required. A vision model can also see two PNG screenshots that you supply.

```sh
export ALIGN_URL=http://127.0.0.1:8000/v1/chat/completions
export ALIGN_MODEL=your-local-model
node cli.js diff before.html after.html --assist > comparison.json
# Optional visual context, before first and after second
node cli.js diff before.html after.html --assist before.png after.png > comparison.json
```

When both sides have unmatched blocks, the CLI sends those blocks and any supplied screenshots to that endpoint. Screenshots can reveal the whole page. Use a trusted local endpoint for confidential material. The model must return JSON such as `{"pairs":[{"from":"b2","to":"b5"}]}`. Missing, reused and incompatible IDs are rejected. A valid match can still be wrong. Check it before proposing a change.

Paste the CLI output under **Compare → Use suggested block matches** with the same candidate HTML. The server recomputes the changes against its own current page. The UI labels assisted matches. You can also supply a plain array of pairs. The model never gets a review token or a decision tool from this integration.

## Agent interface

The CLI uses JSON over HTTP. In a second terminal, load the agent token from your secret manager. For the local demo use the following commands.

```sh
export REVIEW_URL=http://127.0.0.1:3000
export REVIEW_TOKEN=agent
node cli.js state
echo '{"version":1,"key":"id:birds","body":"Add the date range from the calendar."}' | node cli.js comment
echo '{"version":1,"key":"id:title","after":"Walking North Point","body":"Clarify that this is a walking guide."}' | node cli.js suggest
echo '{"version":1,"id":1,"body":"Checked the amended dates."}' | node cli.js reply
node cli.js export 1 > /tmp/first.html
```

For direct integration send `POST /api/<action>` with JSON and `Authorization: Bearer <token>`. Send `{}` for `state`. Read the current `version` before any write. Changed versions fail closed, so reload and recheck the relevant text.

| Action | JSON fields besides version |
| --- | --- |
| version | None. Returns the original source for the requested version. |
| compare | html, optional hints array |
| comment | key, body |
| suggest | key, after (whole replacement block text), body (rationale) |
| reply | id, body |
| accept, reject, resolve | id. Owner only. |

## Kubernetes

Build the image, push to your registry, and replace the example image in [deploy/kubernetes.yaml](deploy/kubernetes.yaml). Use an isolated namespace with a default storage class. Create the Secret from a private environment file containing the three token variables. Keep that file outside the repository.

```sh
docker build -t registry.example.com/pageverdict:0.1.0 .
docker push registry.example.com/pageverdict:0.1.0
kubectl create secret generic pageverdict --from-env-file=/secure/pageverdict.env
kubectl create configmap pageverdict-page --from-file=page.html=example.html
kubectl apply -f deploy/kubernetes.yaml
kubectl rollout status deployment/pageverdict
kubectl port-forward service/pageverdict 3000:80
```

The manifest uses a single non-root pod, a private ClusterIP service, and a persistent volume. The example ConfigMap is for small, nonsensitive input. Mount a protected file instead for sensitive documents. Use TLS, an authenticated ingress and request limits before sharing beyond localhost. Keep one replica and one writer per volume. This prototype has no SSO, per-person attribution, automated publishing or cross-document access controls.

## Tests

```sh
npm test
npx playwright install chromium --only-shell
npm run test:browser
```

The tests cover matching, markup preservation, stale proposals, role enforcement, persistence, a mock text and image endpoint, and a Chromium review session. Model quality depends on the chosen endpoint and documents.

[MIT license](LICENSE)
