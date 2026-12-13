import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { Effect } from "effect"
import assert from "node:assert/strict"
import { registerNativeTaskHost, type NativeTaskHostOptions } from "../host.ts"
import { acquireTaskHud } from "../hud-controller.ts"

export type HudHostFixtureOptions = Omit<
  NativeTaskHostOptions,
  "contextForCall" | "renderOutput" | "onCloseFailure"
>

const hostOptions = (
  options: HudHostFixtureOptions,
): NativeTaskHostOptions => ({
  ...options,
  contextForCall: call =>
    Effect.succeed({
      actorId: call.sessionId,
      requestId: call.toolCallId,
      now: Date.now(),
      cancellation: "forbidden",
    }),
  renderOutput: outcome => Effect.succeed(JSON.stringify(outcome)),
  onCloseFailure: error =>
    Effect.sync(() => assert.fail(JSON.stringify(error))),
})

export default (pi: ExtensionAPI): void => {
  pi.events.emit("issue-task-hud-test-host", {
    register: (options: HudHostFixtureOptions) =>
      registerNativeTaskHost(pi, hostOptions(options)),
    registerWithObserverFailure: (options: HudHostFixtureOptions) =>
      registerNativeTaskHost(
        new Proxy(pi, {
          get: (target, property, receiver) =>
            property === "on"
              ? (name: string, handler: unknown) => {
                  if (name === "turn_end")
                    assert.fail("SDK observer unavailable")
                  return Reflect.apply(target.on, target, [name, handler])
                }
              : Reflect.get(target, property, receiver),
        }),
        hostOptions(options),
      ),
    acquire: (options: Omit<Parameters<typeof acquireTaskHud>[0], "pi">) =>
      acquireTaskHud({ ...options, pi }),
  })
}
