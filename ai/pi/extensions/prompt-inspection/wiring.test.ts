import assert from "node:assert/strict"
import test from "node:test"
import { renderLocalPromptInspection } from "./index.ts"
import { projectLocalPromptSources } from "./projection.ts"

test("the local widget renders only projected sources and follows disclosure", () => {
  const path = "/fixture/AGENTS.md"
  let expanded = false
  let render: ((width: number) => string[]) | undefined
  const ctx = {
    mode: "tui" as const,
    ui: {
      getToolsExpanded: () => expanded,
      setWidget: (
        _key: string,
        factory: (() => { render(width: number): string[] }) | undefined,
      ) => {
        render = factory?.().render
      },
    },
  }
  const sources = projectLocalPromptSources(
    [{ path, content: "LOCAL_CANARY" }],
    [{ path: "/fixture/APPEND_SYSTEM.md", content: "ADDENDUM_CANARY" }],
    "ADDENDUM_CANARY",
    {
      project_context: `<project_context>\nProject-specific instructions and guidelines:\n\n<project_instructions path="${path}">\nLOCAL_CANARY\n</project_instructions>\n</project_context>`,
      addendum:
        "<addendum>\nreplaced-ADDENDUM_CANARY-with-unattributed-text\n</addendum>",
    },
  )
  renderLocalPromptInspection(ctx, sources)
  assert.ok(render)
  assert.match(render(80).join("\n"), /AGENTS\.md/)
  assert.doesNotMatch(render(80).join("\n"), /CANARY/)
  expanded = true
  assert.match(render(80).join("\n"), /LOCAL_CANARY/)
  assert.doesNotMatch(render(80).join("\n"), /ADDENDUM_CANARY/)
  renderLocalPromptInspection(ctx, [
    { path, content: "ordinary\ttext\nDEL:\u007f C1:\u009b" },
  ])
  const controlPreview = render(80).join("\n")
  assert.ok(controlPreview.includes("DEL:\\u007f C1:\\u009b"))
  assert.doesNotMatch(controlPreview, /[\u007f-\u009f]/u)
  renderLocalPromptInspection(ctx, [])
  assert.equal(render, undefined)
})
