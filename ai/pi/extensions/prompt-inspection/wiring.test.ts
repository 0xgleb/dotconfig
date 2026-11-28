import assert from "node:assert/strict"
import test from "node:test"
import { installLocalPromptInspection } from "./index.ts"

test("assembly and final context hooks show only attributed fixtures", () => {
  const hooks = new Map<string, unknown>()
  const path = "/fixture/AGENTS.md"
  installLocalPromptInspection(
    {
      on: (name, fn) => {
        hooks.set(name, fn)
        return () => {
          hooks.delete(name)
        }
      },
    },
    new Set([path]),
    [
      { path: "/fixture/APPEND_SYSTEM.md", content: "ADDENDUM_CANARY" },
      { path: "/fixture/extra.md", content: "SECOND_CANARY" },
    ],
  )
  let expanded = false
  let widget: unknown
  const ctx = {
    mode: "tui",
    ui: {
      getToolsExpanded: () => expanded,
      setWidget: (_key: string, value: unknown) => {
        widget = value
      },
    },
  }
  const emit = (name: string, event: unknown) => {
    const fn = hooks.get(name)
    assert.ok(typeof fn === "function")
    assert.equal(fn(event, ctx), undefined)
  }
  emit("before_agent_start", {
    systemPromptOptions: {
      contextFiles: [
        { path, content: "LOCAL_CANARY" },
        { path: "/other/AGENTS.md", content: "PROTECTED_CANARY" },
      ],
    },
  })
  emit("context_with_system", {
    messages: [
      {
        role: "system",
        sections: {
          project_context: `Project-specific instructions and guidelines:\n\n<project_instructions path="${path}">\nLOCAL_CANARY\n</project_instructions>\n\n<project_instructions path="/other/AGENTS.md">\nPROTECTED_CANARY\n</project_instructions>`,
          preamble: "PROTECTED_CANARY",
          addendum: "replaced-ADDENDUM_CANARY-with-unattributed-text",
        },
      },
    ],
  })
  assert.ok(typeof widget === "function")
  const component = widget()
  assert.match(component.render(80).join("\n"), /AGENTS.md/)
  assert.doesNotMatch(component.render(80).join("\n"), /CANARY/)
  expanded = true
  assert.match(component.render(80).join("\n"), /LOCAL_CANARY/)
  assert.doesNotMatch(component.render(80).join("\n"), /PROTECTED_CANARY/)
  assert.doesNotMatch(component.render(80).join("\n"), /ADDENDUM_CANARY/)
  emit("context_with_system", {
    messages: [
      {
        role: "system",
        sections: { addendum: "ADDENDUM_CANARY\n\nSECOND_CANARY" },
      },
    ],
  })
  assert.ok(typeof widget === "function")
  assert.match(widget().render(80).join("\n"), /ADDENDUM_CANARY/)
  assert.match(widget().render(80).join("\n"), /extra\.md[^\n]*\nSECOND_CANARY/)
  emit("session_shutdown", {})
  assert.equal(widget, undefined)
})
