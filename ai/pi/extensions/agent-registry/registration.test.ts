import assert from "node:assert/strict"
import test from "node:test"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"

import {
  REGISTRY_IDENTITY_REQUEST_EVENT,
  REGISTRY_INTENT_REQUEST_EVENT,
} from "../shared/registry-intent-events.ts"
import { RUNTIME_VERSION_REQUEST_EVENT } from "../shared/runtime-version.ts"
import { installRegistrationHost } from "../shared/registration-host-fixture.ts"

type RegisteredTool = Parameters<ExtensionAPI["registerTool"]>[0]

const importHooks = installRegistrationHost()
const { default: registryExtension } = await import("./index.ts").finally(() =>
  importHooks.deregister(),
)

const registration = () => {
  const subscriptions = new Set<string>()
  const hooks = new Set<string>()
  const tools = new Map<string, RegisteredTool>()
  const api = {
    events: {
      on: (name: string) => {
        subscriptions.add(name)
        return () => subscriptions.delete(name)
      },
      emit: () => {},
    },
    on: (name: string) => hooks.add(name),
    registerMessageRenderer: () => {},
    registerCommand: () => {},
    registerTool: (tool: RegisteredTool) => tools.set(tool.name, tool),
  }
  Reflect.apply(registryExtension, undefined, [api])
  return { subscriptions, hooks, tools }
}

test("registry registration subscribes only to current coordination events", () => {
  const runtime = registration()
  assert.deepEqual(
    runtime.subscriptions,
    new Set([
      RUNTIME_VERSION_REQUEST_EVENT,
      REGISTRY_INTENT_REQUEST_EVENT,
      REGISTRY_IDENTITY_REQUEST_EVENT,
    ]),
  )
  assert.deepEqual(
    runtime.hooks,
    new Set([
      "session_start",
      "agent_settled",
      "input",
      "before_agent_start",
      "session_shutdown",
    ]),
  )
})
