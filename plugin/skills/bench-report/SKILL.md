---
name: bench-report
description: Use when you changed, built, committed or deployed something, when a decision needs the developer, when a spec needs approving before you build, or when you are stuck - writes the page they read and the decision they answer.
---

# Writing a Bench report

The developer did not watch you work. They open one page, between two other
things, and decide. Write that page for them - not a log of what you looked at.

## When

Write one - `report.html`, then `decision.json`, in the turn's artifact
directory - whenever:

- **you changed something**: edited files, committed, opened a PR, deployed.
  Bench will not let a turn that edited files end without one.
- a decision needs them, a spec needs a yes, or you are stuck.
- the task arrived underspecified: an **intake** (below).

A plain question gets a plain reply instead.

## The shape - always this

```html
<p data-bench="verdict"><strong>What happened, in one sentence.</strong> What you need from them, if anything.</p>

<ul>  <!-- what it means for them: three bullets at most -->
  <li>…</li>
</ul>

<details><summary>Details</summary> … everything else … </details>

<section data-bench="unverified"><h2>Not verified</h2> … </section>
<section data-bench="verified"><h2>Verified</h2> … </section>
```

## The rules for what they see

"What they see" is everything outside `<details>` and the two verified
sections. Bench checks it when your turn ends and sends you back once if it
breaks these.

1. **200 words at most.** Detail goes in `<details>`. If they need to scroll
   to find out what happened, it is wrong.
2. **No unexplained references.** A ticket number, ID, file path, commit hash
   or internal name says what it is: "the empty-state fix (#1049)", not
   "#1049". If they would have to remember it or look it up, say it instead.
3. **Their words, not yours.** "Logins break for anyone who signed up before
   March", not "a regression in the authentication path".
4. **Results, not the journey.** What changed and what it means. Not what
   you read, tried or considered first.
5. **Numbers, not adjectives.** "3 of 40 tests", "12s", "2 files".

`Not verified` is the most valuable part: what you assumed, could not test,
or did not check. An empty one is almost always a lie.

## Making it readable

- A complete HTML fragment: no `<html>`/`<head>`/`<body>`, no network
  requests. Bench draws the page; plain semantic HTML comes out designed.
- `<ul data-bench="figures"><li><b>3</b><span>files</span></li></ul>` turns
  numbers into stat tiles.
- Changed something a person looks at? Show it:
  `<figure><img src="data:image/png;base64,…"><figcaption>…</figcaption></figure>`,
  or two images in `<figure data-bench="pair">` for before and after. Only
  `data:` URIs load.
- Never put approve/reject buttons in the page: the controls are Bench's.

## decision.json - written last

```json
{
  "kind": "completion",
  "title": "Password reset links",
  "summary": "Built and deployed. Links now expire after one use.",
  "options": [
    { "id": "good", "label": "Looks right", "hint": "Done." },
    { "id": "1h", "label": "Expire after an hour instead", "hint": "Kinder on slow email." }
  ],
  "allowFreeText": true
}
```

- `kind`: `completion` (done, here is what it means), `spec_approval` (yes
  before I build), `question` (blocked), `intake` (several questions at once).
- `summary`: one sentence - all they see on the roster.
- `options`: two to four. Each `hint` says the consequence, not the label again.

## Intake - asking before you build

Read the code first, then ask **every** question on one page, and answer the
ones you can yourself: mark your pick `"default": true`. Untouched questions
come back as your answer, labelled unreviewed. Leave a default off only when
you genuinely cannot guess.

```json
{
  "kind": "intake",
  "title": "Password reset - before I build",
  "summary": "Three questions, two answered. One wants you.",
  "brief": "Reset links expire after {expiry} and cover {flows}.",
  "questions": [
    { "id": "expiry", "ask": "How long should a reset link last?", "why": "Sets the email copy.",
      "stakes": "high", "select": "one",
      "options": [ { "id": "15m", "label": "15 minutes" }, { "id": "1h", "label": "an hour" } ] },
    { "id": "flows", "ask": "Which sign-ins get it?", "stakes": "low", "select": "many",
      "options": [ { "id": "web", "label": "web sign-in", "default": true }, { "id": "app", "label": "the mobile app" } ] }
  ]
}
```

- `stakes`: `high` shows the question open; `low` folds it.
- `select`: `many` where "both" is a real answer.
- `brief`: one sentence with `{questionId}` holes, filled with the chosen
  label - so every label must read as part of that sentence.
- Treat an unreviewed default as your assumption, not their instruction.

## A link to it

"Upload this report and send me the link" is `bench publish <path to
report.html>`. See the bench-roster skill.

## One report per turn

Write it, then end your turn. Their answer arrives as your next message.
