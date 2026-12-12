---
title: Building context from approved records
description: Compare a reviewed document with the newest version at the same path, then check citations and exclusions before sharing a prompt.
---

A reviewer approves the sentence “Retry at most twice.” Before you assemble
an agent's prompt, someone changes the same file to say “Retry up to five
times.” Which sentence should the agent receive?

[`@jpahd/context-records`](/context-records/api/overview/) calls a piece of
text and its source information a **record**. A record can describe a document,
a commit or even a change you haven't committed. The way you select a record
determines which version goes into the prompt:

- Use [`buildContextPromptDraftFromRecords`](/context-records/api/prompt/functions/buildcontextpromptdraftfromrecords/)
  when approval applies to **the text a reader saw**. Pass the reviewed records.
- Use [`buildContextPromptDraft`](/context-records/api/prompt/functions/buildcontextpromptdraft/)
  when the request is for **the newest version of a source**. Pass the available
  records and the keys to select.

Neither function reads the repository, asks for approval or sends a prompt.

## Compare the two selections

After [building the workspace](/#run-the-examples), save this as
`context.mjs` in the Repokit root and run `node context.mjs`. The documents
and blob IDs are synthetic. The example uses no private files or services.

```js
import assert from "node:assert/strict";
import {
  buildContextPromptDraft,
  buildContextPromptDraftFromRecords,
  contextSourceKey,
  documentContext,
} from "@jpahd/context-records";

function policy(objectId, preview, updatedAt) {
  const record = documentContext({
    authority: "canonical", path: "docs/retry.md",
    title: "Retry policy", objectId, preview,
  });
  return { ...record, updatedAt };
}

const original = policy("a".repeat(40), "Retry at most twice.", 1000);
// Keep the snapshot shown to the reviewer, not a pointer into a changing list.
const approved = structuredClone(original);
const revision = policy("b".repeat(40), "Retry up to five times.", 2000);

const key = contextSourceKey(approved.source);
assert.equal(key, contextSourceKey(revision.source));

const reviewed = buildContextPromptDraftFromRecords([approved], {
  maxTokens: 1024,
});
const latest = buildContextPromptDraft([original, revision], {
  selectedSourceKeys: [key], maxTokens: 1024,
});

assert.ok(reviewed.text.includes("Retry at most twice."));
assert.ok(!reviewed.text.includes("Retry up to five times."));
assert.ok(latest.text.includes("Retry up to five times."));
console.log(reviewed.citations[0].label); // file docs/retry.md object aaaaaaaaaaaa
console.log(latest.citations[0].label);   // file docs/retry.md object bbbbbbbbbbbb
```

Both drafts cite `docs/retry.md`, but only the first cites the original blob
(`aaaaaaaaaaaa` in the abbreviated label). The second cites the newer blob
(`bbbbbbbbbbbb`).

Why? The [source key](/context-records/api/sources/functions/contextsourcekey/)
groups these documents by path and optional session. It omits the blob ID.
For each requested key the builder picks the record with the largest `updatedAt`.
[`documentContext`](/context-records/api/sources/functions/documentcontext/)
sets it to zero, so the example supplies timestamps in milliseconds. If two
timestamps tie, the later input wins. Neither builder consults Git to decide
which version is newer.

The distinction also matters when browsing history.
[`aggregateContextRecords`](/context-records/api/aggregation/functions/aggregatecontextrecords/)
keeps both versions of this document in the group's `current` list because
their content differs. Here `current` means *not superseded*, not *approved*,
*newest* or *fresh*.

## Check what was left out

Append this block to `context.mjs` and run it again:

```js
const stale = { ...revision, freshness: "stale" };
const draft = buildContextPromptDraft([original, stale], {
  selectedSourceKeys: [key], maxTokens: 1024,
});
assert.equal(draft.text, "");
assert.deepEqual(draft.excluded, [{ sourceKey: key, reason: "stale" }]);

const long = policy("c".repeat(40), "Example. ".repeat(1000), 3000);
const limited = buildContextPromptDraftFromRecords([long, approved], {
  maxTokens: 1024,
});
assert.equal(limited.excluded[0].reason, "budget");
assert.equal(limited.citations[0].source.objectId, approved.source.objectId);
```

Marking the newest record stale does **not** make the key-based builder fall
back to the old one. A requested key absent from the input gives `missing`.
Your application decides when to mark a record stale. Moving a branch
doesn't change the record you already have.

Both builders consider selections in order. A record that would exceed the
budget is skipped whole, and later records can still fit. The second example
intentionally supplies two records with the same key. Check the citation's
`source.objectId` to see which blob made it into the draft; the key alone
can't tell you.

`maxTokens` must be an integer from 128 through 32,768. The
[estimate](/context-records/api/prompt/functions/estimatecontexttokens/) counts
roughly four UTF-16 code units per token, including the prompt framing. It
isn't a model tokenizer. Reserve space for the question and check the final
request against the model's actual limit.

## Review the draft before sharing

- **Verify the source.** For a [committed file](/api/repository-core/functions/getrepositoryfile/),
  keep the repository and `file.ref` alongside the record. Use `file.objectId`
  for the blob and only the reviewed text as the preview. A document citation
  doesn't record a line range or commit. Keep a selection's original coordinates
  separately if you need to reopen those lines.
- **Distinguish evidence from observations.** Documents and commits are
  canonical, session outcomes are derived, and working changes, branches and
  tool artifacts are observations. A checkout can change without HEAD moving.
  The [policy check](/context-records/api/policy/functions/assertcontextpolicy/)
  catches a mismatched category and provenance, not fabricated content.
- **Check what will be shared.** Review titles, statements and citation labels as well
  as the preview. Paths, session IDs and tool errors can appear in the text.
  Keep each collection scoped to one repository. A [private note](/source-annotations/)
  on an approved file is not itself approved. Don't copy its body into a record
  without separate permission.
- **Keep citations with the draft.** IDs such as `C1` are local to one draft.
  Use `draft.citations` to resolve them, not the abbreviated display labels.
  If `draft.text` is empty, nothing was included. Otherwise it ends with
  `Question:` and a space for your question. JSON encoding keeps the fields
  separate, but an agent can still mistake quoted instructions for commands.

For an example using a real temporary Git repository, run
`node examples/repository-review.mjs`. It checks that a citation still points
to the reviewed blob after a branch moves and that a private note stays out
of the prompt.
