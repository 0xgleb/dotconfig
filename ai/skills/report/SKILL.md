---
name: report
description: Prepare and deliver authorized, provenance-bearing Telegram messages for the owner. Covers status, findings, handoffs, questions, corrections, sign-offs, and escalations.
---

# Report

Use the report goal to decide what earns a line. Lead with what needs attention.
Group longer reports with short headers and keep each item's identifier and
consequence together. A short update can fit in one line.

## Deliver it

An owner report is outbound transport, never an inbound agent message. Do not
send it through a dispatcher and do not use the retired `relay-to-owner:` frame:
that extra inbox hop could inject an agent report into Pi under an authenticated
owner envelope.

In Pi, queue an authorized owner report with its goal:

```
report_owner { text: "<report>", goal: "<what the owner needs from this report>" }
```

Use `report_owner { text: "<report>" }` for the default goal: what changed,
needs action or remains blocked. Verify facts first. Pi reviews the draft
against the goal and may revise it.

For either CLI delivery lane below, apply
[Power Unslop](../power-unslop/SKILL.md) with the audience and goal before
calling the direct sender:

```
pi-bridge owner-report --sender "$stable_agent_id" < "$reviewed_report"
```

The delivered Telegram message begins with an immutable provenance line such as
`Agent report · claude-review-duty · direct via Piece of Pi`. Report content
cannot impersonate an owner command, and it never enters an agent inbox.

A final EOD or team update explicitly prepared for the owner to forward
unchanged to stakeholders is not an agent report. Native Pi sessions use the
separate typed lane:

```
deliver_stakeholder_update { text: "<exact verified update>" }
```

CLI lanes use:

```
pi-bridge stakeholder-update --sender "$stable_agent_id" < "$reviewed_update"
```

That Telegram message carries the stakeholder copy without a sender banner.
Review either CLI payload without surrounding whitespace. Native job audit
metadata records sender, timestamp, size, and outcome. Never use this lane for
status, findings, handoffs, questions, or anything addressed to the owner as
owner; those remain ordinary provenance-bearing reports.

Only typed delivery evidence counts. A queued bridge message is not delivery.
Use the native job ID to confirm `status=delivered` in
`report_delivery { action: "status", jobId: "<id>" }` or the report UI.
Stakeholder jobs preserve the exact text. On `needs-revision`, the author
repairs the draft and resubmits once authorized for the revised text.

Direct CLI delivery succeeds only with exit zero and JSON
`result.outcome === "delivered"`. The stakeholder mode identifies the lane. On
failure, retain the report and error in durable task state. For uncertain or
partial delivery, verify what arrived before retrying.

## What renders

The [Telegram renderer](../../pi/extensions/remote-control/telegram-format.ts)
supports these four Markdown constructs:

| Write                        | Renders as  |
| ---------------------------- | ----------- |
| `**text**`                   | bold        |
| `` `text` ``                 | inline code |
| `[label](https://url)`       | tapped link |
| triple-backtick fenced block | code block  |

Everything else is literal text. There are **no** headings, italics, tables,
blockquotes, or bullet glyphs — a `#` renders as a `#`, and a leading `-` is
just a hyphen, which is fine and reads as a list. Do not reach for markup the
renderer does not have; it arrives as punctuation and looks broken.

Messages split at 4000 characters on rendered lines. Prefer one chunk when the
required content fits.

## Shape

Lead with what needs the owner. Sort by what they must do, never chronologically
and never by which agent produced it.

Historical example; verify current status before reusing any item:

```
**Planning**

- [#75](https://github.com/0xgleb/dotconfig/issues/75) - asynchronous planning across projects.

**Tooling**

- [#76](https://github.com/0xgleb/dotconfig/issues/76) - remove obsolete tracker tooling and organization-specific routing.
```

Rules that make it scannable:

- Include a count when it summarizes information the reader cannot see in the
  list.
- **One item per line.** A line that wraps three times on a phone is a paragraph
  wearing a list's clothes.
- **Lead each item with its identifier**, so the eye lands on `#75` and not on
  the fourth clause of a sentence.
- **Blank line between sections.** It is the only visual separation available.
- Put the diagnosis on the item, not in a trailing narrative paragraph.
- Say what is BLOCKED and on what. An unowned item with no blocker reads as
  something Gleb must do now, which may be false. For a blocked or failed
  command, follow the global exact-command rule. Put the invocation in its own
  code block below the item rather than shortening it to fit a phone screen.

## Links that carry a route

A link is the only interactive element the renderer has, so it is the whole
budget for getting the owner from the report to the thing. Spend it on the
destination that answers the question the item raises, and build it from
identifiers you already hold — never guess a URL.

| Destination            | Shape                                               |
| ---------------------- | --------------------------------------------------- |
| GitHub PR              | `https://github.com/<owner>/<repo>/pull/<number>`   |
| GitHub issue           | `https://github.com/<owner>/<repo>/issues/<number>` |
| External doc/reference | its verified canonical or source-provided URL       |

**Every external reference must carry its corresponding verified link.** This
includes PRs, issues, external docs, specifications, dashboards, and any other
outside destination mentioned in the report. If a verified link is unavailable,
omit the external reference or state that its link is unverified without
inventing one.

Use GitHub links for PRs and issues, including when branches have dependencies.
Link dependent PRs explicitly when that context matters. Use only identifiers
verified from source or tool output; do not invent an owner, repository, or
issue number to complete a plausible-looking link.

## What to leave out

- Your process. What you tried, in what order, and how long it took is your
  concern, not theirs.
- For change-only reports, use the [Focus critic](../focus-critic/SKILL.md) to
  identify routine state that can be omitted.
- Restating the request or recapping a correction. Give the corrected fact and
  its practical consequence instead.
- Acknowledgments, apologies, self-reproach, declarations of agreement and
  promises of compliance anywhere in the report, including the closing line.
- Credentials, prompts, raw logs, and full diffs. Reference by `file:line`, PR
  number, or request id.
- Reassurance and unsolicited lists of non-actions. Mention a non-event only
  when it answers a question or changes a decision about risk.

## Sign-off reports

A session ending has one extra duty: everything it knows dies with it. Name each
open item, its current diagnosis, and who or what it is blocked on — an item
that only says "unowned" forces the owner to rediscover what you already knew.
Then verify delivery before tearing down, because a sign-off that failed to send
is indistinguishable from a session that had nothing to say.
