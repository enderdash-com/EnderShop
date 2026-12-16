import { Context, Effect, Fiber, Latch, Schema } from "effect"

import { ShopSettings } from "./shop-services"
import type { ShopConfigurationError } from "./shop-services"

interface ExecuteConsoleCommandInput {
  command: string
  organizationId: string
  serverId: string
}
const lookupSchema = Schema.Struct({
  found: Schema.Boolean,
  username: Schema.optional(Schema.String),
  uuid: Schema.optional(Schema.String),
  primary_group: Schema.optional(Schema.String),
  groups: Schema.String.pipe(Schema.Array, Schema.mutable),
})
const groupSchema = Schema.Struct({
  name: Schema.String,
  display_name: Schema.optional(Schema.String),
  weight: Schema.optional(Schema.Finite),
})
const snapshotSchema = Schema.Struct({
  found: Schema.Boolean,
  user: Schema.optional(
    Schema.Struct({
      uuid: Schema.String,
      username: Schema.optional(Schema.String),
      primary_group: Schema.String,
      groups: groupSchema.pipe(Schema.Array, Schema.mutable),
      prefix: Schema.optional(Schema.String),
      suffix: Schema.optional(Schema.String),
    })
  ),
})
const resultFields = {
  requestId: Schema.String,
  serverId: Schema.String,
  success: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
}
const commandResponseSchema = Schema.Struct({
  ...resultFields,
  command: Schema.String,
  commandResult: Schema.NullOr(Schema.Finite),
})
const lookupResponseSchema = Schema.Struct({
  ...resultFields,
  lookup: Schema.NullOr(lookupSchema),
})
const snapshotResponseSchema = Schema.Struct({
  ...resultFields,
  result: Schema.NullOr(snapshotSchema),
})
export type LuckPermsLookup = typeof lookupSchema.Type

const encodeRequestBody = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Unknown)
)

export class EnderdashError extends Schema.TaggedError<
  EnderdashError,
  { readonly brand: unique symbol }
>()("EnderdashError", {
  operation: Schema.String,
  reason: Schema.Literals(["transport", "rejected", "response"]),
  message: Schema.String,
  uncertain: Schema.optionalKey(Schema.Boolean),
  cause: Schema.optionalKey(Schema.Unknown),
}) {}

type GatewayFailure = EnderdashError | ShopConfigurationError
export class EnderdashGateway extends Context.Service<
  EnderdashGateway,
  {
    readonly execute: (
      input: ExecuteConsoleCommandInput
    ) => Effect.Effect<typeof commandResponseSchema.Type, GatewayFailure>
    readonly resolve: (
      username: string
    ) => Effect.Effect<LuckPermsLookup | null, GatewayFailure>
    readonly snapshot: (input: {
      username?: string
      uuid?: string
    }) => Effect.Effect<typeof snapshotSchema.Type | null, GatewayFailure>
  }
>()("web/lib/server/enderdash/EnderdashGateway") {}

type EnderdashFetch = (url: string, init: RequestInit) => Promise<Response>

/**
 * Builds the gateway from the caller's ShopSettings. Settings are read when
 * an operation runs, so building the gateway needs no credentials.
 */
export const makeEnderdashGateway = Effect.fnUntraced(function* (
  fetcher: EnderdashFetch = fetch
) {
  const settings = yield* ShopSettings
  const gatewayScope = yield* Effect.scope
  const target = Effect.gen(function* () {
    return {
      organizationId: yield* settings.require("ENDERDASH_ORGANIZATION_ID"),
      serverId: yield* settings.require("ENDERDASH_SERVER_ID"),
    }
  })
  const request = <TValue>(
    operation: string,
    input: object,
    schema: Schema.Decoder<TValue>,
    submitted: boolean
  ) =>
    Effect.gen(function* () {
      const baseUrl = yield* settings.require("ENDERDASH_BASE_URL")
      const apiKey = yield* settings.require("ENDERDASH_API_KEY")
      const failure = (cause: unknown) =>
        Schema.is(EnderdashError)(cause)
          ? cause
          : EnderdashError.make({
              operation,
              reason: "transport",
              uncertain: submitted,
              message: "Enderdash is unavailable. Try again shortly.",
              cause,
            })
      const response = Effect.scoped(
        Effect.acquireUseRelease(
          Effect.sync(() => new AbortController()),
          (controller) =>
            Effect.gen(function* () {
              const expired = yield* Latch.make()
              yield* Effect.sleep("10 seconds").pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    controller.abort()
                  }).pipe(Effect.andThen(expired.open))
                ),
                Effect.interruptible,
                Effect.forkScoped
              )
              const body = yield* encodeRequestBody(input).pipe(
                Effect.mapError(failure)
              )
              const fetchResponse = Effect.tryPromise({
                try: () =>
                  fetcher(
                    `${baseUrl.replace(/\/$/u, "")}/api/http/servers/${operation}`,
                    {
                      method: "POST",
                      headers: {
                        "Content-Type": "application/json",
                        "X-API-Key": apiKey,
                      },
                      body,
                      signal: controller.signal,
                    }
                  ),
                catch: failure,
              })
              // An interrupted read can outlive its request if the fetcher ignores
              // abort. Register the reader in the request scope so a late response
              // closes immediately, even when the scope has already closed.
              const acquire = Effect.acquireRelease(
                Effect.gen(function* () {
                  const result = yield* fetchResponse
                  const reader:
                    | ReadableStreamDefaultReader<Uint8Array>
                    | undefined = result.body?.getReader()
                  const cancel = reader
                    ? yield* Effect.cached(
                        Effect.tryPromise({
                          try: () => reader.cancel(),
                          catch: failure,
                        }).pipe(
                          Effect.catch(() =>
                            Effect.logDebug(
                              "Could not cancel the Enderdash response reader"
                            )
                          )
                        )
                      )
                    : Effect.void
                  return { result, reader, cancel }
                }),
                ({ reader, cancel }) =>
                  cancel.pipe(
                    Effect.ensuring(
                      Effect.sync(() => {
                        reader?.releaseLock()
                      })
                    )
                  )
              )
              // Reads can finish acquiring after request cancellation. The gateway owns that
              // fiber, while the request scope closes any late reader. Commands settle in place.
              const { result, reader, cancel } = yield* submitted
                ? acquire
                : acquire.pipe(
                    Effect.forkIn(gatewayScope, { startImmediately: true }),
                    Effect.flatMap((pending) =>
                      pending.pipe(
                        Fiber.join,
                        Effect.raceFirst(
                          expired.await.pipe(
                            Effect.andThen(() =>
                              Effect.fail(failure(controller.signal.reason))
                            )
                          )
                        )
                      )
                    )
                  )
              if (reader) {
                yield* expired.await.pipe(
                  Effect.interruptible,
                  Effect.andThen(Effect.uninterruptible(cancel)),
                  Effect.forkScoped
                )
              }
              yield* Effect.try({
                try: () => {
                  controller.signal.throwIfAborted()
                },
                catch: failure,
              })
              if (!result.ok) {
                const uncertain =
                  submitted && (result.status >= 500 || result.status === 408)
                return yield* EnderdashError.make({
                  operation,
                  reason: uncertain ? "transport" : "rejected",
                  uncertain,
                  message: uncertain
                    ? "Enderdash could not confirm the command result."
                    : "Enderdash rejected the request.",
                })
              }
              let bytes = 0
              let text = ""
              const decoder = new TextDecoder()
              if (reader)
                for (;;) {
                  const chunk = yield* Effect.tryPromise({
                    try: () => reader.read(),
                    catch: failure,
                  })
                  yield* Effect.try({
                    try: () => {
                      controller.signal.throwIfAborted()
                    },
                    catch: failure,
                  })
                  if (chunk.done) break
                  bytes += chunk.value.byteLength
                  if (bytes > 1024 * 1024)
                    return yield* EnderdashError.make({
                      operation,
                      reason: "response",
                      uncertain: submitted,
                      message: "Enderdash returned an oversized response.",
                    })
                  text += decoder.decode(chunk.value, { stream: true })
                }
              return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(
                text + decoder.decode()
              ).pipe(
                Effect.mapError((cause) =>
                  EnderdashError.make({
                    operation,
                    reason: "response",
                    uncertain: submitted,
                    message: "Enderdash returned an invalid response.",
                    cause,
                  })
                )
              )
            }),
          (controller) =>
            Effect.sync(() => {
              controller.abort()
            })
        )
      )
      // Commands may have succeeded despite a lost acknowledgement. Finish the
      // single submitted request before interruption; never retry it here.
      return yield* submitted ? response.pipe(Effect.uninterruptible) : response
    })
  return {
    execute: (input) =>
      request("executeConsoleCommand", input, commandResponseSchema, true).pipe(
        Effect.filterOrFail(
          (result) => result.success,
          (result) =>
            EnderdashError.make({
              operation: "executeConsoleCommand",
              reason: result.commandResult === 2 ? "rejected" : "response",
              uncertain: result.commandResult !== 2,
              message: result.error || "Enderdash rejected the console command",
            })
        )
      ),
    resolve: (username) =>
      Effect.gen(function* () {
        const server = yield* target
        const result = yield* request(
          "resolveLuckPermsUsername",
          { ...server, username },
          lookupResponseSchema,
          false
        )
        if (!result.success)
          return yield* EnderdashError.make({
            operation: "resolveLuckPermsUsername",
            reason: "rejected",
            message: result.error || "Could not resolve Minecraft username",
          })
        return result.lookup
      }),
    snapshot: (input) =>
      Effect.gen(function* () {
        const server = yield* target
        const result = yield* request(
          "getLuckPermsSnapshot",
          {
            ...server,
            ...(input.uuid
              ? { uuid: input.uuid }
              : { username: input.username }),
          },
          snapshotResponseSchema,
          false
        )
        if (!result.success)
          return yield* EnderdashError.make({
            operation: "getLuckPermsSnapshot",
            reason: "rejected",
            message: result.error || "Could not load LuckPerms snapshot",
          })
        return result.result
      }),
  } satisfies Context.Service.Shape<typeof EnderdashGateway>
})

export const executeEnderdashConsoleCommand = (
  input: ExecuteConsoleCommandInput
) => EnderdashGateway.pipe(Effect.flatMap((gateway) => gateway.execute(input)))
export const resolveMinecraftUsername = (username: string) =>
  EnderdashGateway.pipe(Effect.flatMap((gateway) => gateway.resolve(username)))
export const getLuckPermsSnapshot = (input: {
  username?: string
  uuid?: string
}) =>
  EnderdashGateway.pipe(Effect.flatMap((gateway) => gateway.snapshot(input)))
