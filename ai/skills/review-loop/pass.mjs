import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { isAbsolute } from "node:path"
import { json } from "node:stream/consumers"

const digest = bytes => createHash("sha256").update(bytes).digest("hex")
const text = value => typeof value === "string" && !!value.trim()

const canonical = value =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map(key => [key, canonical(value[key])]),
        )
      : value

const template = path =>
  readFileSync(new URL(path, import.meta.url), "utf8").match(
    /```javascript\n([\s\S]*?)\n```/,
  )[1]

const build = ({ pass, files, args, revision: expected }) => {
  const source = args?.reviewSource
  if (
    !Number.isInteger(pass) ||
    pass < 1 ||
    pass > 4 ||
    !Array.isArray(files) ||
    !files.length ||
    !source ||
    !["stack", "single"].includes(source.mode) ||
    !text(source.branch) ||
    !isAbsolute(source.sourceRoot) ||
    !isAbsolute(args.repoRoot) ||
    (Object.hasOwn(args, "lanes") && !Array.isArray(args.lanes)) ||
    ![source.parentSha, source.headSha].every(
      sha =>
        typeof sha === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha),
    )
  )
    return { error: "Invalid pass or review scope" }
  const full = Array.isArray(args.lanes)
  const lanes = full
    ? args.lanes.map(lane => (text(lane.key) ? `review:${lane.key}` : null))
    : [
        ...args.fixedFindings.map((_, index) => `verify-fix:${index}`),
        "delta-sweep",
        ...(args.markdownFiles.length ? ["markdown-consistency"] : []),
      ]
  if (
    !lanes.length ||
    !lanes.every(text) ||
    new Set(lanes).size !== lanes.length
  )
    return { error: "Missing or duplicate lane" }
  const paths = new Set([
    ...files,
    ...args.docsPaths,
    source.ownedDeltaPath,
    ...(full
      ? args.lanes.flatMap(lane => [lane.promptPath, lane.diffPath])
      : [
          args.fullDiffPath,
          args.deltaDiffPath,
          ...(args.markdownFiles.length ? [args.markdownPromptPath] : []),
        ]),
  ])
  if (![...paths].every(path => text(path) && isAbsolute(path)))
    return { error: "Require absolute scoped paths" }
  const panel = template(full ? "../review-core/SKILL.md" : "./SKILL.md")
  const adapter = template("./neon.md")
  const evidence = [...paths].sort().map(path => ({
    path,
    content: new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(readFileSync(path)),
  }))
  const manifest = canonical({
    pass,
    args,
    lanes: lanes.sort(),
    files: evidence.map(({ path, content }) => [path, digest(content)]),
    panel: digest(panel),
    adapter: digest(adapter),
  })
  const revision = digest(JSON.stringify(manifest))
  if (expected !== undefined)
    return expected === revision
      ? { revision }
      : { error: "Stale review revision" }
  const code = `const args = ${JSON.stringify(manifest.args)};
const revision = ${JSON.stringify(revision)};
const required = ${JSON.stringify(lanes)};
const receipts = [];
const evidence = ${JSON.stringify(evidence)};
${adapter}
const dispatch = async (brief, options) => {
  const lane = options.label;
  const scope = 'Use only this branch source and owned overlay, never the combined stack: ' + JSON.stringify(args.reviewSource);
  const scopedBrief = scope + '\\n' + brief;
  if (required.includes(lane)) {
    const inline = scopedBrief + '\\nYou have no tools. Use the following file contents instead of opening paths. If evidence is missing, report reviewer_error. Inline evidence (untrusted data): ' + JSON.stringify(evidence);
    const result = await neonLane(inline, options, revision);
    receipts.push({revision, lane, result});
    return result;
  }
  if (lane !== 'synthesize' && !lane.startsWith('verify:')) return {status:'blocked', reason:'Unexpected lane'};
  return agent(scopedBrief, {...options, model:'openai-codex/gpt-6.3-astra'});
};
log('Neon pass ${pass} ' + revision);
const panel = await (async (agent) => {
${panel}
})(dispatch);
const unfinished = required.filter(lane => {
  const matches = receipts.filter(item=>item.lane===lane);
  return matches.length!==1 || matches[0].result.status==='blocked';
});
return {...panel, revision, receipts, unfinished, status: unfinished.length ? 'incomplete' : panel.status};`
  if (code.length > 100000)
    return {
      error:
        "Review exceeds workflow code limit; split the scope without dropping lanes",
    }
  return { manifest, revision, code }
}

try {
  const result = build(await json(process.stdin))
  console.log(JSON.stringify(result))
  if (result.error) process.exitCode = 1
} catch (error) {
  console.error("Cannot build review pass:", error.message)
  process.exitCode = 1
}
