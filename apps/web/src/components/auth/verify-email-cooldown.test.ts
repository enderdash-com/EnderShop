import assert from "node:assert/strict"

import { Effect } from "effect"
import type { Duration } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { TestClock } from "effect/testing"

import { appRuntime } from "@/lib/atom-runtime"
import { effectTest } from "@/tests/effect-test"

import {
  RESEND_COOLDOWN_SECONDS,
  resendCooldownAtom,
  resendCooldownTimerAtom,
} from "./verify-email-cooldown"

const adjustClockAtom = appRuntime.fn((duration: Duration.Input) =>
  TestClock.adjust(duration)
)

// The registry removes unmounted atoms in a scheduled task.
const runScheduledTasks = Effect.promise(
  () =>
    new Promise((resolve) => {
      setTimeout(resolve, 0)
    })
)

function setup() {
  // React's default registry keeps unused atoms for 400 ms.
  const registry = AtomRegistry.make({
    defaultIdleTTL: 400,
    initialValues: [[appRuntime.layer, TestClock.layer()]],
  })
  // The verify-email card keeps the cooldown mounted for its whole life.
  registry.mount(resendCooldownAtom)
  registry.mount(adjustClockAtom)
  const advance = (duration: Duration.Input) =>
    Effect.suspend(() => {
      registry.set(adjustClockAtom, duration)
      return AtomRegistry.getResult(registry, adjustClockAtom, {
        suspendOnWaiting: true,
      })
    })
  return { advance, registry }
}

effectTest(
  "the resend cooldown counts down each second until it reaches zero",
  () =>
    Effect.gen(function* () {
      const { advance, registry } = setup()
      registry.mount(resendCooldownTimerAtom)

      yield* advance("999 millis")
      assert.equal(registry.get(resendCooldownAtom), RESEND_COOLDOWN_SECONDS)
      yield* advance("1 millis")
      assert.equal(
        registry.get(resendCooldownAtom),
        RESEND_COOLDOWN_SECONDS - 1
      )
      yield* advance("1 second")
      assert.equal(
        registry.get(resendCooldownAtom),
        RESEND_COOLDOWN_SECONDS - 2
      )

      registry.set(resendCooldownAtom, 1)
      yield* advance("1 second")
      assert.equal(registry.get(resendCooldownAtom), 0)
      yield* advance("1 second")
      assert.equal(registry.get(resendCooldownAtom), 0)
    })
)

effectTest("unmounting the timer stops the resend cooldown", () =>
  Effect.gen(function* () {
    const { advance, registry } = setup()
    const unmount = registry.mount(resendCooldownTimerAtom)

    yield* advance("1 second")
    assert.equal(registry.get(resendCooldownAtom), RESEND_COOLDOWN_SECONDS - 1)

    unmount()
    yield* runScheduledTasks
    yield* advance("5 seconds")
    assert.equal(registry.get(resendCooldownAtom), RESEND_COOLDOWN_SECONDS - 1)
  })
)
