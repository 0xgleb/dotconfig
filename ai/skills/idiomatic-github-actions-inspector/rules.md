# GitHub Actions

## Patterns to check

| Signal                                                                     | Example                                              | Approach                                   |
| -------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------ |
| Third-party action pinned to a tag                                         | `uses: foo/bar@v3` or `@main`                        | pin to full commit SHA with `# v3` comment |
| `pull_request_target` + checkout of PR head                                | `ref: ${{ github.event.pull_request.head.sha }}`     | never run untrusted code with secrets      |
| Untrusted input in `run:`                                                  | `run: echo "${{ github.event.pull_request.title }}"` | pass via `env:`, reference `"$TITLE"`      |
| No top-level `permissions:` block                                          | Workflow relies on default token scope               | set `permissions: {}` then grant per job   |
| Over-broad token scope                                                     | `permissions: write-all`                             | grant only the scopes used                 |
| Secret echoed or logged                                                    | `run: echo ${{ secrets.TOKEN }}`                     | never print secrets                        |
| Secret as plaintext CLI arg                                                | `--password ${{ secrets.PW }}`                       | pass via `env:` / stdin                    |
| No `concurrency:` group                                                    | Redundant runs pile up on rapid pushes               | add group with `cancel-in-progress`        |
| No `timeout-minutes` on job                                                | Job inherits 6-hour default                          | set a tight timeout                        |
| `secrets: inherit` to reusable workflow                                    | Passes every secret unconditionally                  | pass only named secrets                    |
| `curl ...                                                                  | bash` of remote script                               | Piping the network into a shell            |
| Duplicated job bodies across files                                         | Same steps copy-pasted per workflow                  | extract reusable/composite workflow        |
| Mutable cache key                                                          | `key: build` with no lockfile hash                   | derive from `hashFiles(...)`               |
| `actions/checkout` with `persist-credentials: true` then untrusted step    | Token left on disk for later steps                   | set `persist-credentials: false`           |
| Self-hosted runner on public-repo PRs                                      | `runs-on: self-hosted` triggered by forks            | isolate or restrict to trusted events      |
| Workflow triggered by `issue_comment` running PR code without author check | No `if:` gating on association                       | gate on `author_association`               |
| Setting outputs via deprecated commands                                    | `::set-output` / `::set-env`                         | use `$GITHUB_OUTPUT` / `$GITHUB_ENV`       |
| `GITHUB_TOKEN` passed to third-party action needlessly                     | `with: token: ${{ secrets.GITHUB_TOKEN }}`           | omit unless the action requires it         |

## Useful patterns

- Actions pinned to full commit SHAs with version comments
- `permissions: {}` top-level, narrow grants per job
- Untrusted input passed through `env:` then quoted
- `concurrency:` group with `cancel-in-progress: true`
- Explicit `timeout-minutes` on every job
- OIDC (`id-token: write`) instead of stored cloud keys
- Reusable workflow / composite action for shared steps
- `matrix` for fan-out, `if:` to gate fork/draft runs
- `actions/cache` keyed on `hashFiles('**/lockfile')`
- `persist-credentials: false` when the token isn't reused
