import { Effect, Layer, ManagedRuntime, Schema } from "effect"

// Browser code has several entry points: React event handlers, React effects
// and library callbacks. They all run their Effects through this one runtime.
const clientRuntime = ManagedRuntime.make(Layer.empty)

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

/** Runs an Effect from an event handler or callback that expects a Promise. */
export function runClientEffect<TValue, TError>(
  program: Effect.Effect<TValue, TError>
): Promise<TValue> {
  return clientRuntime.runPromise(program)
}

/**
 * Starts an Effect without waiting for it. The returned function interrupts
 * it, so a React effect can return it as its cleanup.
 */
export function startClientEffect<TValue>(
  program: Effect.Effect<TValue>
): () => void {
  const interrupt = clientRuntime.runCallback(program)
  return () => {
    interrupt()
  }
}
