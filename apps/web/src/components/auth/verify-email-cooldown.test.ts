import assert from "node:assert/strict"
import { test } from "node:test"

import { Effect } from "effect"
import type { Duration } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { TestClock } from "effect/testing"

import { appRuntime } from "@/lib/atom-runtime"

import {
  RESEND_COOLDOWN_SECONDS,
  resendCooldownAtom,
  resendCooldownTimerAtom,
} from "./verify-email-cooldown"

const adjustClockAtom = appRuntime.fn((duration: Duration.Input) =>
  TestClock.adjust(duration)
)

// The registry removes unmounted atoms in a scheduled task.
const runScheduledTasks = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 0)
  })

function setup() {
  // React's default registry keeps unused atoms for 400 ms.
  const registry = AtomRegistry.make({
    defaultIdleTTL: 400,
    initialValues: [[appRuntime.layer, TestClock.layer()]],
  })
  // The verify-email card keeps the cooldown mounted for its whole life.
  registry.mount(resendCooldownAtom)
  registry.mount(adjustClockAtom)
  const advance = async (duration: Duration.Input) => {
    registry.set(adjustClockAtom, duration)
    await Effect.runPromise(
      AtomRegistry.getResult(registry, adjustClockAtom, {
        suspendOnWaiting: true,
      })
    )
  }
  return { advance, registry }
}

test("the resend cooldown counts down each second until it reaches zero", async () => {
  const { advance, registry } = setup()
  registry.mount(resendCooldownTimerAtom)

  await advance("999 millis")
  assert.equal(registry.get(resendCooldownAtom), RESEND_COOLDOWN_SECONDS)
  await advance("1 millis")
  assert.equal(registry.get(resendCooldownAtom), RESEND_COOLDOWN_SECONDS - 1)
  await advance("1 second")
  assert.equal(registry.get(resendCooldownAtom), RESEND_COOLDOWN_SECONDS - 2)

  registry.set(resendCooldownAtom, 1)
  await advance("1 second")
  assert.equal(registry.get(resendCooldownAtom), 0)
  await advance("1 second")
  assert.equal(registry.get(resendCooldownAtom), 0)
})

test("unmounting the timer stops the resend cooldown", async () => {
  const { advance, registry } = setup()
  const unmount = registry.mount(resendCooldownTimerAtom)

  await advance("1 second")
  assert.equal(registry.get(resendCooldownAtom), RESEND_COOLDOWN_SECONDS - 1)

  unmount()
  await runScheduledTasks()
  await advance("5 seconds")
  assert.equal(registry.get(resendCooldownAtom), RESEND_COOLDOWN_SECONDS - 1)
})
