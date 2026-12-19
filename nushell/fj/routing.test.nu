use std/assert

source routing.nu

# --- no args: status ---

def "test fj no args returns status" [] {
  assert equal (fj-route) { tool: "status", args: [] }
}

# --- ui: gitui ---

def "test fj ui routes to gitui" [] {
  assert equal (fj-route ui) { tool: "gitui", args: [] }
}

def "test fj ui passes extra args" [] {
  assert equal (
    fj-route ...[ui -p somerepo]
  ) { tool: "gitui", args: ["-p", "somerepo"] }
}

# --- session directory encodings ---

def "test claude-project-dirname encodes dots and slashes" [] {
  let encoded = (claude-project-dirname "/Users/0xgleb/.config")
  assert equal $encoded "-Users-0xgleb--config"
}

def "test claude-project-dirname encodes underscores" [] {
  let encoded = (claude-project-dirname "/a/b_c/d.e")
  assert equal $encoded "-a-b-c-d-e"
}

def "test pi-project-dirname matches pi session storage" [] {
  assert equal (
    pi-project-dirname "/Users/0xgleb/.config"
  ) "--Users-0xgleb-.config--"
}

def "test pi session id parses from a saved session path" [] {
  assert equal (
    pi-session-id-from-path "/sessions/2026-09-01T00-00-00_shared-session.jsonl"
  ) "shared-session"
}

def "test crashed Pi PID is excluded from live session IDs" [] {
  let agents = [
    { agent_id: "live:pid:42", pid: 42 }
    { agent_id: "crashed:pid:77", pid: 77 }
    { agent_id: "legacy", pid: 99 }
  ]
  assert equal (live-pi-session-ids $agents [42 99]) [live legacy]
}

def "test inactive Pi session selection skips every live session" [] {
  assert equal (
    select-inactive-pi-session
      [newest active-other recoverable]
      [newest active-other]
  ) [recoverable]
  assert equal (select-inactive-pi-session [newest] [newest]) []
}

def "test Pi continue becomes an exact inactive session selection" [] {
  assert equal (
    replace-pi-continue [--thinking high --continue "resume work"] "recoverable"
  ) [--thinking high --session recoverable "resume work"]
}

def "test live-safe Pi resume selects the newest inactive session" [] {
  let route = { tool: pi, args: [--thinking, high, --continue] }
  assert equal (
    live-safe-pi-resume-route $route [live recoverable older] [live]
  ) { tool: pi, args: [--thinking high --session recoverable] }
}

def "test live-safe Pi resume preserves continue when the newest session is inactive" [] {
  let route = { tool: pi, args: [--thinking, high, --continue] }
  assert equal (
    live-safe-pi-resume-route $route [recoverable older] [older]
  ) $route
}

def "test live-safe Pi resume refuses to duplicate the only live session" [] {
  let route = { tool: pi, args: [--thinking, high, --continue] }
  try {
    live-safe-pi-resume-route $route [live] [live]
    assert false "duplicate live resume should have failed"
  } catch {|error|
    assert ($error.msg | str contains "already live")
    assert ($error.msg | str contains "jf clanker --new")
  }
}

# --- clanker-route: Pi by default, Claude by opt-in ---

def "test clanker agy uses ordinary Pi session selection unless new" [] {
  let route = (clanker-route true true --agy "inspect this")
  assert equal $route.tool "pi"
  let model = ["--model", "antigravity/gemini-4-neon", "--thinking", "medium"]
  assert equal $route.args [...$model "--continue" "inspect this"]
  let selected = (live-safe-pi-resume-route $route [busy old] [busy])
  assert equal $selected.args [...$model "--session" old "inspect this"]
  assert equal (live-safe-pi-resume-route $route [latest older] []) $route
  assert equal (live-safe-pi-resume-route $route [] []) $route
  assert equal (
    clanker-route true false --agy --session old
  ).args [...$model "--session" old]
  assert equal (clanker-route true false --agy --new).args $model
  assert equal (clanker-route false false --agy).args $model
  assert equal (
    clanker-route false false --agy --thinking low
  ).args ["--model", "antigravity/gemini-4-neon", "--thinking", "low"]
  let other = (
    clanker-route true false --agy --new --model antigravity/gemini-4-carbon
  )
  assert equal $other.args ["--model" "antigravity/gemini-4-carbon"]
  for flag in [
    "--claude"
    "--dispatcher"
    "--provider"
  ] {
    assert error { clanker-route true true --agy $flag }
  }
  assert error { clanker-route false false --agy --model other/model }
  assert error { clanker-route false false --agy --model }
}

def "test clanker defaults to pi and resumes" [] {
  let route = (clanker-route true true)
  assert equal $route.tool "pi"
  assert (("--continue" in $route.args)) "should resume the Pi session"
  assert equal $route.args ["--continue"]
}

def "test clanker starts fresh when pi has no session" [] {
  let route = (clanker-route false true "fix the bug")
  assert equal $route.tool "pi"
  assert (not ("--continue" in $route.args))
  assert (("fix the bug" in $route.args))
}

def "test clanker new starts a fresh pi session" [] {
  let route = (clanker-route true true --new "fix the bug")
  assert (not ("--continue" in $route.args))
  assert (not ("--new" in $route.args)) "--new is consumed"
  assert equal $route.args ["fix the bug"]
}

def "test clanker forwards explicit pi thinking on a fresh session" [] {
  let route = (clanker-route true true --new --thinking high)
  assert equal $route.args ["--thinking" "high"]
}

def "test clanker does not double an explicit pi continue flag" [] {
  let count = (
    clanker-route true true --continue
    | get args
    | where { $in == "--continue" }
    | length
  )
  assert equal $count 1
}

def "test clanker honours explicit pi session flags" [] {
  let route = (clanker-route true true --session abc123)
  assert (not ("--continue" in $route.args))
  assert (("abc123" in $route.args))
}

def "test clanker dispatcher runs pi on the local model with the loop prompt" [] {
  let route = (clanker-route false false --dispatcher)
  assert equal $route.tool "pi-dispatcher"
  assert (("ollama/qwen3.5:9b" in $route.args))
  assert (("/loop 10m /register" in $route.args))
  assert (not ("--dispatcher" in $route.args)) "--dispatcher is consumed"
}

def "test clanker dispatcher resumes without re-sending the loop prompt" [] {
  let route = (clanker-route true false --dispatcher)
  assert equal $route.tool "pi-dispatcher"
  assert (("--continue" in $route.args))
  assert (not ("/loop 10m /register" in $route.args))
}

def "test clanker dispatcher forwards an explicit prompt instead of the default" [] {
  let route = (clanker-route false false --dispatcher "check the bridge inbox")
  assert (("check the bridge inbox" in $route.args))
  assert (not ("/loop 10m /register" in $route.args))
}

def "test clanker dispatcher forwards an explicit model override after the default" [] {
  let route = (
    clanker-route false false --dispatcher --model "ollama/other-local"
  )
  let indexed = ($route.args | enumerate)
  let default_index = (
    $indexed | where item == "ollama/qwen3.5:9b" | first | get index
  )
  let override_index = (
    $indexed | where item == "ollama/other-local" | first | get index
  )
  assert (
    $override_index > $default_index
  ) "explicit --model must come after the default so pi's last-wins parsing applies it"
}

def "test clanker claude preserves auto workflows" [] {
  let route = (clanker-route true true --claude)
  assert equal $route.tool "claude"
  assert (("--continue" in $route.args))
  assert (("auto" in $route.args))
  let settings = (
    $route.args | skip until { $in == "--settings" } | get 1 | from json
  )
  assert equal $settings.effortLevel "high"
  assert equal $settings.enableWorkflows true
}

def "test clanker claude consumes selector and supports remote control" [] {
  let route = (clanker-route true true --claude --remote-control "fix the bug")
  assert equal $route.tool "claude"
  assert (not ("--claude" in $route.args))
  assert (("--remote-control" in $route.args))
  assert (("fix the bug" in $route.args))
}

def "test clanker never adds claude remote control to pi" [] {
  let route = (clanker-route true true --remote-control)
  assert equal $route.tool "pi"
  assert (not ("--remote-control" in $route.args))
}

# The `clanker` wrapper in mod.nu is --wrapped: user flags land in $args as
# strings and are spread into clanker-route at runtime. Spread values are never
# re-parsed as flags, so selectors must be consumed from the rest args.

def "test clanker claude selector routes when spread as runtime args" [] {
  let args = ["--claude", "fix the bug"]
  let route = (clanker-route true true ...$args)
  assert equal $route.tool "claude"
  assert (not ("--claude" in $route.args)) "--claude is consumed"
  assert (("fix the bug" in $route.args))
}

def "test clanker new selector starts fresh when spread as runtime args" [] {
  let args = ["--new", "fix the bug"]
  let route = (clanker-route true true ...$args)
  assert equal $route.tool "pi"
  assert (not ("--continue" in $route.args)) "--new suppresses resume"
  assert (not ("--new" in $route.args)) "--new is consumed"
}

def "test full fj module loads and renders help" [] {
  let module_path = $env.CURRENT_FILE | path dirname | to nuon
  let command = [$"use ($module_path)", "fj help"] | str join (char newline)
  let result = (do { ^nu --commands $command } | complete)
  assert ($result.exit_code == 0) $result.stderr
  assert ($result.stdout | str contains "fj — unified dev command")
}

# Exercise real Git discovery through the full module; But itself is an inert
# test executable, so a routing failure cannot mutate a GitButler workspace.
def --wrapped fixture-git [...args: string] {
  let result = (do { ^git ...$args } | complete)
  assert equal $result.exit_code 0 $result.stderr
  $result.stdout
}

def "test full fj dispatch respects real main and linked worktrees" [] {
  let module_dir = ($env.CURRENT_FILE | path dirname)
  let container = (
    $module_dir
    | path dirname
    | path dirname
    | path join .tmp fj-routing-integration
  )
  mkdir $container
  let root = (mktemp --directory --tmpdir-path $container run.XXXXXXXXXX)
  let main_dir = ($root | path join main)
  let bin_dir = ($root | path join bin)
  let linked_dir = ($main_dir | path join .tmp worktrees secondary)
  let outcome = (
    try {
      mkdir $main_dir $bin_dir
      let spy = ($bin_dir | path join but)
      "#!/usr/bin/env nu\ndef main [...args: string] { print 'FJ_TEST_BUT' }\n"
      | save $spy
      ^chmod +x $spy
      assert equal $env.LAST_EXIT_CODE 0
      do {
      cd $main_dir
      fixture-git init --initial-branch=gitbutler/workspace | ignore
      fixture-git config user.name fj-test | ignore
      fixture-git config user.email fj-test@example.invalid | ignore
      fixture-git config status.short "false" | ignore
      fixture-git config status.branch "true" | ignore
      fixture-git commit --allow-empty -m fixture | ignore
      fixture-git worktree add -b gitbutler/linked $linked_dir | ignore
    }
      let command = (
        [$"use ($module_dir | to nuon)", "fj"] | str join (char newline)
      )
      let main_result = (
        do {
      with-env {PATH: ($env.PATH | prepend $bin_dir)} {
        cd $main_dir
        ^nu --commands $command
      }
    }
        | complete
      )
      assert equal $main_result.exit_code 0 $main_result.stderr
      assert ($main_result.stdout | str contains "FJ_TEST_BUT")
      let linked_result = (
        do {
      with-env {PATH: ($env.PATH | prepend $bin_dir)} {
        cd $linked_dir
        ^nu --commands $command
      }
    }
        | complete
      )
      assert equal $linked_result.exit_code 0 $linked_result.stderr
      assert (not ($linked_result.stdout | str contains "FJ_TEST_BUT"))
      assert ($linked_result.stdout | str contains "gitbutler/linked")
      { ok: true }
    } catch {|err|
      { ok: false, message: $err.msg }
    }
  )
  # The fixture repository contains its linked slot and its registration; none
  # is registered in the source repository. Dispose this invocation's root on
  # success/failure; never remove the shared container or another run's files.
  rm -r $root
  if not $outcome.ok {
    error make {msg: $outcome.message}
  }
}

def "test topology fixtures support concurrent runs" [] {
  let results = (
    1..2
    | par-each
        --threads 2
        { |_|
    try {
      test full fj dispatch respects real main and linked worktrees
      {ok: true, message: ""}
    } catch {|err| {ok: false, message: $err.msg}}
  }
  )
  assert equal ($results | length) 2
  for result in $results {
    assert $result.ok $result.message
  }
}

# --- mut: stack modify ---

def "test fj mut routes to stack modify" [] {
  assert equal (fj-route mut) { tool: "stack", args: ["modify"] }
}

def "test fj mut passes flags" [] {
  assert equal (fj-route ...[mut -a]) { tool: "stack", args: ["modify", "-a"] }
}

# --- stack-style commands ---

def "test fj ss routes to stack" [] {
  assert equal (fj-route ss) { tool: "stack", args: ["ss"] }
}

def "test fj create routes to stack" [] {
  assert equal (fj-route ...[create my-branch -m msg]) {
    tool: "stack", args: ["create", "my-branch", "-m", "msg"]
  }
}

def "test fj sync routes to stack" [] {
  assert equal (fj-route sync) { tool: "stack", args: ["sync"] }
}

def "test fj co routes to stack" [] {
  assert equal (fj-route co) { tool: "stack", args: ["co"] }
}

def "test fj fold routes to stack" [] {
  assert equal (fj-route fold) { tool: "stack", args: ["fold"] }
}

def "test fj squash routes to stack" [] {
  assert equal (fj-route squash) { tool: "stack", args: ["squash"] }
}

def "test fj untrack routes to stack" [] {
  assert equal (fj-route ...[untrack 03-14-nvim_life]) {
    tool: "stack", args: ["untrack", "03-14-nvim_life"]
  }
}

def "test fj log routes to git" [] {
  assert equal (fj-route log) { tool: "git", args: ["log"] }
}

# --- whitelisted git commands ---

def "test fj diff routes to git" [] {
  assert equal (fj-route diff) { tool: "git", args: ["diff"] }
}

def "test fj add routes to git" [] {
  assert equal (fj-route ...[add -A]) { tool: "git", args: ["add", "-A"] }
}

def "test fj status routes to git" [] {
  assert equal (fj-route status) { tool: "git", args: ["status"] }
}

def "test fj push routes to git" [] {
  assert equal (
    fj-route push origin main
  ) { tool: "git", args: ["push", "origin", "main"] }
}

def "test fj stash routes to git" [] {
  assert equal (fj-route stash) { tool: "git", args: ["stash"] }
}

def "test fj show routes to git" [] {
  assert equal (fj-route ...[show HEAD]) { tool: "git", args: ["show", "HEAD"] }
}

def "test fj blame routes to git" [] {
  assert equal (fj-route ...[blame src/main.rs]) {
    tool: "git", args: ["blame", "src/main.rs"]
  }
}

# --- internal passthrough commands ---
# check/clanker/take/issue/pr/md are dedicated subcommands that shadow
# main, so fj-route never sees them (see routing.nu); only do/help reach here.

def "test fj do routes to do" [] {
  assert equal (fj-route do) { tool: "do", args: [] }
}

def "test fj help routes to help" [] {
  assert equal (fj-route help) { tool: "help", args: [] }
}

def "test fj unknown command returns unknown" [] {
  assert equal (
    fj-route ...[yeet lmao]
  ) { tool: "unknown", args: ["yeet", "lmao"] }
}

def "test fj garbage returns unknown" [] {
  assert equal (
    fj-route ...[yolo swag]
  ) { tool: "unknown", args: ["yolo", "swag"] }
}

# --- vcs backend detection ---

def "test vcs-backend organization linked worktree is plain git" [] {
  assert equal (
    vcs-backend
      "/home/u/code/example-org/service/.worktrees/secondary"
      "/home/u"
      true
      false
  ) "git"
}

def "test vcs-backend organization unmanaged main worktree is plain git" [] {
  assert equal (
    vcs-backend "/home/u/code/example-org/service" "/home/u" false true
  ) "git"
}

def "test vcs-backend nested organization path has no special backend" [] {
  assert equal (
    vcs-backend
      "/home/u/code/example-org/service/dashboard/src"
      "/home/u"
      false
      false
  ) "git"
}

def "test vcs-backend managed organization main worktree uses gitbutler" [] {
  assert equal (
    vcs-backend "/home/u/code/example-org/service" "/home/u" true true
  ) "but"
}

def "test vcs-backend other main repo managed by gitbutler is but" [] {
  assert equal (
    vcs-backend "/home/u/code/example-team/service" "/home/u" true true
  ) "but"
}

def "test vcs-backend gitbutler-managed linked worktree is plain git" [] {
  assert equal (
    vcs-backend
      "/home/u/code/example-team/service/.worktrees/secondary"
      "/home/u"
      true
      false
  ) "git"
}

def "test vcs-backend other repo not gitbutler-managed is git" [] {
  assert equal (
    vcs-backend "/home/u/code/example-team/service" "/home/u" false true
  ) "git"
}

def "test vcs-backend dotconfig not gitbutler-managed is git" [] {
  assert equal (vcs-backend "/home/u/.config" "/home/u" false true) "git"
}

def "test vcs-backend path outside code dir does not change backend" [] {
  assert equal (
    vcs-backend "/home/u/work/example-org/service" "/home/u" false false
  ) "git"
}

# --- resolve-stack: backend + verb translation ---

def "test resolve-stack rejects retired and unknown backends" [] {
  for backend in ["gt", "unknown"] {
    assert equal (resolve-stack { tool: "stack", args: ["ss"] } $backend) {
      tool: "unsupported", args: ["ss", $backend]
    }
  }
}

def "test resolve-stack passes through non-stack git route" [] {
  assert equal (
    resolve-stack { tool: "git", args: ["push"] } "but"
  ) { tool: "git", args: ["push"] }
}

def "test resolve-stack passes through internal route" [] {
  assert equal (
    resolve-stack { tool: "do", args: [] } "but"
  ) { tool: "do", args: [] }
}

# gitbutler verb translation

def "test resolve-stack but translates modify to amend keeping flags" [] {
  assert equal (resolve-stack { tool: "stack", args: ["modify", "-a"] } "but") {
    tool: "but", args: ["amend", "-a"]
  }
}

def "test resolve-stack but translates ss to push all" [] {
  assert equal (resolve-stack { tool: "stack", args: ["ss"] } "but") {
    tool: "but", args: ["push", "all"]
  }
}

def "test resolve-stack but translates sync to pull" [] {
  assert equal (
    resolve-stack { tool: "stack", args: ["sync"] } "but"
  ) { tool: "but", args: ["pull"] }
}

def "test resolve-stack but translates co to apply with branch arg" [] {
  assert equal (
    resolve-stack { tool: "stack", args: ["co", "feature"] } "but"
  ) {
    tool: "but", args: ["apply", "feature"]
  }
}

def "test resolve-stack but translates create to branch new" [] {
  assert equal (
    resolve-stack { tool: "stack", args: ["create", "my-branch"] } "but"
  ) {
    tool: "but", args: ["branch", "new", "my-branch"]
  }
}

def "test resolve-stack but translates untrack to unapply" [] {
  assert equal (
    resolve-stack { tool: "stack", args: ["untrack", "br"] } "but"
  ) {
    tool: "but", args: ["unapply", "br"]
  }
}

def "test resolve-stack but reports cursor-move verb as unsupported" [] {
  assert equal (resolve-stack { tool: "stack", args: ["up"] } "but") {
    tool: "unsupported", args: ["up", "but"]
  }
}

# plain-git fallback translation

def "test resolve-stack git translates modify to commit amend" [] {
  assert equal (resolve-stack { tool: "stack", args: ["modify"] } "git") {
    tool: "git", args: ["commit", "--amend"]
  }
}

def "test resolve-stack git translates create to checkout dash b" [] {
  assert equal (resolve-stack { tool: "stack", args: ["create", "br"] } "git") {
    tool: "git", args: ["checkout", "-b", "br"]
  }
}

def "test resolve-stack git reports squash as unsupported" [] {
  assert equal (resolve-stack { tool: "stack", args: ["squash"] } "git") {
    tool: "unsupported", args: ["squash", "git"]
  }
}

def "test resolve-stack git translates ss to force-with-lease push" [] {
  assert equal (resolve-stack { tool: "stack", args: ["ss"] } "git") {
    tool: "git", args: ["push", "--force-with-lease"]
  }
}

def "test resolve-stack git translates submit to push" [] {
  assert equal (resolve-stack { tool: "stack", args: ["submit"] } "git") {
    tool: "git", args: ["push"]
  }
}

def "test resolve-stack git translates sync to pull" [] {
  assert equal (resolve-stack { tool: "stack", args: ["sync"] } "git") {
    tool: "git", args: ["pull"]
  }
}

def "test resolve-stack git translates co preserving branch arg" [] {
  assert equal (
    resolve-stack { tool: "stack", args: ["co", "feature"] } "git"
  ) {
    tool: "git", args: ["checkout", "feature"]
  }
}

def "test resolve-stack git translates checkout preserving branch arg" [] {
  assert equal (
    resolve-stack { tool: "stack", args: ["checkout", "feature"] } "git"
  ) {
    tool: "git", args: ["checkout", "feature"]
  }
}

def "test resolve-stack git translates rename preserving branch name" [] {
  assert equal (
    resolve-stack { tool: "stack", args: ["rename", "new-name"] } "git"
  ) {
    tool: "git", args: ["branch", "-m", "new-name"]
  }
}

# --- protected-branch force-push guard ---

def "test protected-push-blocked blocks ss on master git backend" [] {
  assert (protected-push-blocked { tool: "stack", args: ["ss"] } "git" "master")
}

def "test protected-push-blocked blocks ss on main but backend" [] {
  assert (protected-push-blocked { tool: "stack", args: ["ss"] } "but" "main")
}

def "test protected-push-blocked allows ss on a feature branch" [] {
  assert (
    not (protected-push-blocked { tool: "stack", args: ["ss"] } "git" "feat/x")
  )
}

def "test default route still blocks protected branch submission" [] {
  let backend = (
    vcs-backend "/home/u/code/example-org/service" "/home/u" false true
  )
  assert (protected-push-blocked (fj-route ss) $backend "master")
}

def "test protected-push-blocked ignores non-ss verbs on master" [] {
  assert (
    not (
      protected-push-blocked { tool: "stack", args: ["sync"] } "git" "master"
    )
  )
}

# --- test runner ---

def main [] {
  print "Running fj routing tests..."
  let tests = (
    scope commands
    | where ($it.type == "custom") and ($it.name | str starts-with "test ")
    | get name
  )

  let test_commands = (
    $tests
    | each {|test_name| [$test_name $"print '  ok ($test_name)'"] | str join (char newline) }
    | str join (char newline)
  )

  ^nu --commands (
    [$"source ($env.CURRENT_FILE)", $test_commands] | str join (char newline)
  )
  if $env.LAST_EXIT_CODE != 0 {
    exit $env.LAST_EXIT_CODE
  }
  print $"(ansi green)All ($tests | length) tests passed(ansi reset)"
}
