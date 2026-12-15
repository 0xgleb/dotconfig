# Independent self-review

For each branch, freeze the panel's scope before dispatch. Set `revision` to the
SHA-256 of a canonical manifest containing repository, branch, base and head
SHAs, pass number, required lane keys, and hashes of the full patch, owned fix
delta, scoped sources and instructions. Recompute it before accepting any
result. A moved head or changed file invalidates the pass. Never send private
inputs to Google without authorization. If authorization or the classified AGY
route is unavailable, report incomplete coverage before dispatch. Do not launch
AGY directly or substitute an Astra review.

Include owned untracked files as additions in the patch and manifest. Encode as
compact UTF-8 JSON with recursively sorted object keys, sorted file paths and
sorted lane keys. Use lowercase hex SHA-256 digests. For fix checks append the
finding's frozen array index to its label, even for identical titles.

In the shared panel workflow insert the following adapter after `args`. Bind
`revision` from the frozen manifest. Replace `agent(prompt, options)` for
`review:` lanes with `neonLane(prompt, options, revision)`. Make the same
replacement for all three independent call sites in `review-delta` (fix checks,
sweep and Markdown). Keep their prompts, schemas and lane keys. Set retries to
zero. The adapter takes only the checkout root from the old routing options;
model, tools and reasoning overrides do not cross into AGY. Use the standard
Astra verification and synthesis steps; neither counts as independent coverage.

```javascript
const neonLane = async (brief, { cwd, label, schema }, revision) => {
  const blocked = (reason) => {
    log(`Neon ${label} incomplete: ${reason}`);
    return { status: "blocked", reason };
  };
  if (typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision)) {
    return blocked("Missing revision digest");
  }
  const valid = (value, rule) => {
    if (rule.enum) return rule.enum.includes(value);
    if (rule.type === "array") {
      return Array.isArray(value) && value.every((x) => valid(x, rule.items));
    }
    if (rule.type === "object") {
      return value !== null && typeof value === "object" &&
        !Array.isArray(value) &&
        (rule.required ?? []).every((key) => Object.hasOwn(value, key)) &&
        Object.entries(rule.properties ?? {}).every(([key, child]) =>
          !Object.hasOwn(value, key) || valid(value[key], child)
        );
    }
    if (rule.type === "integer") return Number.isSafeInteger(value);
    if (rule.type === "string") {
      return typeof value === "string" && !!value.trim();
    }
    return rule.type === "boolean" && typeof value === "boolean";
  };
  log(`Neon ${label} ${revision.slice(0, 12)}`);
  const instruction = JSON.stringify({ revision, lane: label, result: schema });
  const prompt =
    `${brief}\nReturn only JSON. Echo revision and lane exactly. ` +
    `Supply result matching the nested schema: ${instruction}`;
  try {
    const reply = await agent(prompt, { backend: "agy", cwd });
    if (reply.status !== "completed") {
      return blocked(reply.reason || reply.status);
    }
    const receipt = JSON.parse(reply.output);
    if (receipt?.revision !== revision || receipt.lane !== label) {
      return blocked("Wrong revision or lane");
    }
    const result = receipt.result;
    if (!valid(result, schema)) return blocked("Malformed review result");
    if (result.reviewer_error || result.evidence_error) {
      return {
        ...blocked(result.reviewer_error || result.evidence_error),
        partialFindings: result.findings ?? result.new_issues ?? [],
      };
    }
    if (
      result.findings?.length === 0 && label !== "markdown-consistency" &&
      !result.clean_reason?.trim()
    ) {
      return blocked("Missing clean rationale");
    }
    return result;
  } catch (error) {
    return blocked(error.message);
  }
};
```

Before aggregating, save the manifest and every returned lane payload, reason
and partial finding in the pass artifact under its revision and unique key.
Require exact key-set equality and one receipt per key. Reject missing or unread
required files. This adapter supersedes the native-only assignment and
main-session verification exclusions in the generic examples: workflow
verification informs but cannot replace foreground Astra adjudication. Show the
pass number, requested reviewer, verified revision and unfinished lanes in the
existing panel. Preserve completed findings on partial failure. A denial, quota
error, missing lane, unread evidence, malformed result or stale revision is
incomplete, never clean.

Foreground Astra checks every finding against the actual source, records
evidence for each rejection, repairs confirmed defects and runs required checks.
Submit the changed revision for independent review, even after formatting. Count
every full or delta pass toward four per branch. Stop at the cap with
outstanding findings or unreviewed changes listed. Advance only after a complete
clean pass on the final bytes and passing checks.
