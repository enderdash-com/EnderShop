import { Effect } from "effect"
import { Atom } from "effect/reactivity"

import { appRuntime } from "@/lib/atom-runtime"

/** Seconds the resend button stays disabled to prevent spamming the endpoint. */
export const RESEND_COOLDOWN_SECONDS = 60

/**
 * Seconds left before the verification email can be sent again. It starts at
 * the full cooldown and resets when no component uses it.
 */
export const resendCooldownAtom = Atom.make(RESEND_COOLDOWN_SECONDS).pipe(
  Atom.setIdleTTL(0)
)

/**
 * Counts `resendCooldownAtom` down by one each second while a component mounts
 * it. Every change restarts the second, as a new cooldown does. Unmounting it
 * interrupts the countdown at once.
 */
export const resendCooldownTimerAtom = appRuntime
  .atom((get) => {
    const remaining = get(resendCooldownAtom)
    if (remaining <= 0) return Effect.void
    return Effect.sleep("1 second").pipe(
      Effect.andThen(
        Effect.sync(() => {
          get.set(resendCooldownAtom, remaining - 1)
        })
      )
    )
  })
  .pipe(Atom.setIdleTTL(0))
