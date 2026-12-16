import { Data, Either, Schema } from "effect"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, resolve } from "node:path"
import { decodeIssueRepository, type IssueRepository } from "./identity.ts"

const backlog = Schema.Struct({
  /** Human-facing intake selected by this manifest. */
  human: Schema.Literal("github", "obsidian"),
  /** Execution plan store selected independently of human intake. */
  agent: Schema.Literal("beads", "backlog-md"),
})

export interface WorkspaceContext {
  /** Absolute path of the owning manifest. */
  readonly manifestPath: string
  /** Directory relative to which ordinary checkouts are resolved. */
  readonly workspaceRoot: string
  /** Account declared in the manifest, independent of the directory name. */
  readonly owner: string
  /** Qualified repository identity from the active declaration. */
  readonly repo: IssueRepository
  /** Configured ticket and plan adapters. */
  readonly backlog: typeof backlog.Type
}

interface ReviewRepo {
  /** Same owner/name identity used for execution. */
  readonly repo: IssueRepository
  /** Canonical checkout root, including external checkouts. */
  readonly checkout: string
}

export class WorkspaceError extends Data.TaggedError("WorkspaceError")<{
  /** A malformed manifest or overlapping ownership prevents routing. */
  readonly code: "invalid_manifest" | "ambiguous_workspace" | "unavailable"
}> {}

type Result<A> = Either.Either<A, WorkspaceError>

const manifest = Schema.Struct({
  owner: Schema.NonEmptyTrimmedString,
  backlog,
  repos: Schema.Record({
    key: Schema.String,
    value: Schema.Struct({
      active: Schema.Boolean,
      path: Schema.optional(Schema.NonEmptyTrimmedString),
    }),
  }),
})

const invalid = () => new WorkspaceError({ code: "invalid_manifest" })
const unavailable = () => new WorkspaceError({ code: "unavailable" })
const ambiguous = () => new WorkspaceError({ code: "ambiguous_workspace" })

const canonical = (path: string) =>
  Either.try({ try: () => realpathSync(path), catch: unavailable })

const topology = (cwd: string) =>
  Either.gen(function* () {
    const git = spawnSync(
      "git",
      [
        "-C",
        cwd,
        "rev-parse",
        "--path-format=absolute",
        "--show-toplevel",
        "--git-common-dir",
      ],
      { encoding: "utf8", timeout: 5000 },
    )
    if (git.error || git.status !== 0) return yield* Either.left(unavailable())
    const [top, common, extra] = git.stdout.trimEnd().split("\n")
    if (!top || !common || extra !== undefined)
      return yield* Either.left(unavailable())
    return { root: yield* canonical(top), common: yield* canonical(common) }
  })

const inventory = (path: string) =>
  Either.gen(function* () {
    const manifestPath = yield* canonical(path)
    const workspaceRoot = dirname(manifestPath)
    const input = yield* Either.try({
      try: () => readFileSync(manifestPath, "utf8"),
      catch: unavailable,
    })
    const parsed = spawnSync(
      "nu",
      ["--no-config-file", "--stdin", "-c", "from toml | to json --raw"],
      { input, encoding: "utf8", timeout: 5000 },
    )
    if (parsed.error) return yield* Either.left(unavailable())
    if (parsed.status !== 0) return yield* Either.left(invalid())
    const data = yield* Schema.decodeUnknownEither(Schema.parseJson(manifest))(
      parsed.stdout,
      { onExcessProperty: "error" },
    ).pipe(Either.mapLeft(invalid))
    if (Either.isLeft(decodeIssueRepository(`${data.owner}/repo`)))
      return yield* Either.left(invalid())
    const rows = new Map<string, ReviewRepo>()
    const seen = new Set<IssueRepository>()
    for (const [name, spec] of Object.entries(data.repos)) {
      const repo = yield* decodeIssueRepository(`${data.owner}/${name}`).pipe(
        Either.mapLeft(invalid),
      )
      if (seen.has(repo)) return yield* Either.left(ambiguous())
      seen.add(repo)
      if (!spec.active) continue
      const target = spec.path ?? name
      if (
        target.includes("\0") ||
        (target.startsWith("~") && !target.startsWith("~/"))
      )
        return yield* Either.left(invalid())
      const path = target.startsWith("~/")
        ? resolve(homedir(), target.slice(2))
        : resolve(workspaceRoot, target)
      if (!existsSync(path)) continue
      const checkout = yield* canonical(path)
      const git = yield* topology(checkout)
      if (git.root !== checkout) return yield* Either.left(invalid())
      if (rows.has(git.common)) return yield* Either.left(ambiguous())
      rows.set(git.common, { repo, checkout })
    }
    return {
      rows,
      manifestPath,
      workspaceRoot,
      owner: data.owner,
      backlog: data.backlog,
    }
  })

export const listActiveReviewRepos = (
  manifestPath: string,
): Result<readonly ReviewRepo[]> =>
  Either.map(inventory(manifestPath), data => [...data.rows.values()])

export const resolveWorkspace = (
  cwd: string,
  manifestPaths: readonly string[],
): Result<WorkspaceContext | null> =>
  Either.gen(function* () {
    const git = yield* topology(cwd)
    let match: WorkspaceContext | null = null
    for (const path of manifestPaths) {
      const { rows, ...context } = yield* inventory(path)
      const row = rows.get(git.common)
      if (!row) continue
      if (match && match.manifestPath !== context.manifestPath)
        return yield* Either.left(ambiguous())
      match = { ...context, repo: row.repo }
    }
    return match
  })
