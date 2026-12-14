import { Console, Effect, Layer, Schema } from "effect"
import { Atom } from "effect/reactivity"

/**
 * The Effect runtime for React code. Function atoms built with
 * `appRuntime.fn` run their Effects here, so components never run Effects
 * themselves. Add browser services to this layer. Tests replace it with
 * `initialValues: [[appRuntime.layer, layer]]`.
 */
export const appRuntime = Atom.runtime(Layer.empty)

/** A browser library call rejected or threw. `cause` keeps the original error. */
export class ClientOperationError extends Schema.TaggedError<
  ClientOperationError,
  { readonly brand: unique symbol }
>()("ClientOperationError", {
  operation: Schema.String,
  cause: Schema.Unknown,
}) {
  public override get message() {
    return `${this.operation} failed.`
  }
}

/** Calls a Promise-based browser API and keeps its rejection as the cause. */
export function tryClientPromise<TValue>(
  operation: string,
  evaluate: () => PromiseLike<TValue>
) {
  return Effect.tryPromise({
    try: evaluate,
    catch: (cause) => ClientOperationError.make({ operation, cause }),
  })
}

/**
 * Writes an error to the browser console. Library error callbacks set it
 * through `useAtomSet`, with the console arguments as the value.
 */
export const consoleErrorAtom = appRuntime
  .fn((args: ReadonlyArray<unknown>) => Console.error(...args), {
    concurrent: true,
  })
  .pipe(Atom.keepAlive)
