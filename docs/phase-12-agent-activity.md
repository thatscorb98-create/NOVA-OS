# Phase 12 — Agent activity and lead verification

Two features: a timeline you can open to see what each agent actually did, and a
check that stops non-business pages from becoming leads.

## 1. Agent activity

`/activity` (Agents → **Agent activity**, or Home → Operations feed) lists, newest
first, every real event from the cloud:

- **Actions** — rows from `agent_jobs`: the kind (`atlas.discover`,
  `sentinel.verify_lead`, `sterling.score`, `echo.draft_email`, …), which agent
  owns it, its status, attempts and when it ran.
- **Thoughts** — rows from `company_cycles`: NOVA's recorded decision, the reason
  it queued the next step, or the holds that stopped it.

Tap a row to open what it touched:

| Row | What opens |
| --- | --- |
| `atlas.discover` | the search query's outcome and every lead that job found, each marked verified / rejected / unchecked |
| `sentinel.verify_lead` | the lead, its verification verdict and the observed signals |
| `atlas.research` / `sterling.score` | the lead, its score and the stored reasons |
| `echo.draft_email`, `relay.send_email`, `relay.auto_send` | the full message: recipient, subject, body, status, sent time |
| anything else | its result, any error, and the log lines it wrote |

Log lines come from `agent_events`, which already carried `job_id`; the app now
selects it so each step is attached to its job. When a payload points at a row
the phone has not loaded, the row says so rather than inventing content.

### What changed to make it possible

- `leads.discovered_by_job_id` — the discovery job that returned the business, so
  one search's results can be listed.
- `loadJobs` now reads `payload` and `result`; `loadEvents` reads `job_id`,
  `agent_id` and `data`; `loadLeads` reads the verification columns.

## 2. SENTINEL lead verification

Discovery keeps whatever a provider returned. A search result is not proof of a
business — parked domains, listicles, blogs and directory pages all carry an
email address. The chain is now:

```
atlas.discover → sentinel.verify_lead → atlas.research → sterling.score → echo.draft_email
```

`sentinel.verify_lead` fetches the page again and decides from evidence:

**Rejected** when the page is a parked/for-sale/placeholder domain, reads like a
directory, blog or listicle (title or description), has under 120 words, shows no
business evidence at all (no phone, address, hours, prices, services or contact
route), or never names the business and shows only one signal.

**Verified** when the page loads and either the business name is in the title or
at least two independent business signals are present.

**Unverified (`null`)** when the site cannot be read. This is not a pass: research
is not queued, and the lead stays `discovered` with the reason stored.

The verdict, the observed signals, the HTTP status and the reason are stored on
the lead (`verified`, `verification`, `verification_reason`). `sterling.score`
refuses to score a rejected lead, and the Company list shows
`NOT A BUSINESS PAGE · <reason>` or `VERIFIED · <evidence>` on each lead.

## Tests

```bash
deno test supabase/functions/tests/
```

Eleven tests: six for scoring and criteria, five for verification (a real
business passes; a listicle, a parked domain, a thin page and an unreadable page
do not).

Also run `deno check` on the touched modules, `npx tsc --noEmit` and an Expo
Android export.

## Not built

- No paid data source for company registration numbers or Google review counts;
  verification reads the public page only.
- The verdict is a rule set over one page. A business whose only page is a
  JavaScript app with no readable HTML can land as unverified until someone
  checks it by hand; the reason says so.
- No push notification when an action finishes; the timeline is pull-to-refresh.
