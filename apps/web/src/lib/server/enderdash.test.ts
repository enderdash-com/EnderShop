import { expect } from "bun:test"
import assert from "node:assert/strict"

import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  FiberSet,
  Latch,
  Layer,
  Result,
  Schema,
} from "effect"
import { TestClock } from "effect/testing"

import { assertPending, effectTest, toPromise } from "@/tests/effect-test"

import { EnderdashGateway, makeEnderdashGateway } from "./enderdash"
import { runFulfillmentCommands } from "./fulfillment"
import { ShopConfigurationError, ShopSettings } from "./shop-services"

// Request bodies must be JSON strings, so decoding fails for any other body type.
const decodeBody = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown)
)
const decodeCommandBody = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ command: Schema.String }))
)
const decodeTargetBody = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ organizationId: Schema.String }))
)

const settings = Layer.succeed(ShopSettings, {
  require: (name: string) =>
    name === "ENDERDASH_BASE_URL"
      ? Effect.succeed("https://dashboard.example/")
      : Effect.succeed(`value-${name}`),
})
const command = {
  organizationId: "org",
  serverId: "server",
  command: "lp user uuid parent set prime",
}
const envelope = {
  requestId: "request",
  serverId: "server",
  success: true,
  error: null,
}
const executeResult = {
  ...envelope,
  command: command.command,
  commandResult: 1,
}

const withSettings = { layer: settings }

effectTest(
  "Enderdash uses the supported HTTP endpoints, credentials and plain JSON bodies",
  () =>
    Effect.gen(function* () {
      const requests: Array<{ url: string; init: RequestInit }> = []
      const gateway = yield* makeEnderdashGateway((url, init) => {
        requests.push({ url, init })
        if (url.endsWith("executeConsoleCommand"))
          return Promise.resolve(Response.json(executeResult))
        if (url.endsWith("resolveLuckPermsUsername"))
          return Promise.resolve(
            Response.json({
              ...envelope,
              lookup: {
                found: true,
                username: "Player",
                uuid: "uuid",
                groups: [],
              },
            })
          )
        return Promise.resolve(
          Response.json({
            ...envelope,
            result: {
              found: true,
              user: {
                uuid: "uuid",
                primary_group: "prime",
                groups: [{ name: "prime", nodes: [{ key: "extra" }] }],
                nodes: [],
              },
            },
          })
        )
      })
      const executed = yield* gateway.execute(command)
      const resolved = yield* gateway.resolve("Player")
      const snapshot = yield* gateway.snapshot({ uuid: "uuid" })
      assert.equal(executed.commandResult, 1)
      assert.equal(resolved?.username, "Player")
      assert.deepEqual(snapshot?.user?.groups, [{ name: "prime" }])
      assert.deepEqual(
        requests.map((request) => request.url),
        [
          "https://dashboard.example/api/http/servers/executeConsoleCommand",
          "https://dashboard.example/api/http/servers/resolveLuckPermsUsername",
          "https://dashboard.example/api/http/servers/getLuckPermsSnapshot",
        ]
      )
      const bodies = yield* Effect.forEach(
        requests,
        (request) => decodeBody(request.init.body),
        { concurrency: "unbounded" }
      )
      assert.deepEqual(bodies, [
        command,
        {
          organizationId: "value-ENDERDASH_ORGANIZATION_ID",
          serverId: "value-ENDERDASH_SERVER_ID",
          username: "Player",
        },
        {
          organizationId: "value-ENDERDASH_ORGANIZATION_ID",
          serverId: "value-ENDERDASH_SERVER_ID",
          uuid: "uuid",
        },
      ])
      for (const { init } of requests) {
        assert.equal(init.method, "POST")
        assert.equal(
          new Headers(init.headers).get("X-API-Key"),
          "value-ENDERDASH_API_KEY"
        )
        assert.equal(
          new Headers(init.headers).get("Content-Type"),
          "application/json"
        )
      }
    }),
  withSettings
)

effectTest(
  "a lost command acknowledgement is classified as uncertain and never retried",
  () =>
    Effect.gen(function* () {
      let attempts = 0
      const gateway = yield* makeEnderdashGateway(() => {
        attempts++
        return toPromise(
          Effect.fail(new DOMException("lost connection", "NetworkError"))
        )
      })
      const outcome = yield* gateway.execute(command).pipe(Effect.result)
      assert.equal(attempts, 1)
      assert.ok(Result.isFailure(outcome))
      assert.equal(outcome.failure._tag, "EnderdashError")
      assert.equal(outcome.failure.uncertain, true)
    }),
  withSettings
)

effectTest(
  "explicit command rejection and invalid response shape remain different failures",
  () =>
    Effect.gen(function* () {
      const rejected = yield* makeEnderdashGateway(() =>
        Promise.resolve(
          Response.json({
            ...executeResult,
            success: false,
            error: "Server offline",
            commandResult: 2,
          })
        )
      )
      const rejection = yield* Effect.flip(rejected.execute(command))
      expect(rejection).toMatchObject({
        reason: "rejected",
        uncertain: false,
        message: "Server offline",
      })
      const invalid = yield* makeEnderdashGateway(() =>
        Promise.resolve(
          Response.json({ ...executeResult, commandResult: "wrong" })
        )
      )
      const invalidResponse = yield* Effect.flip(invalid.execute(command))
      expect(invalidResponse).toMatchObject({
        reason: "response",
        uncertain: true,
        message: "Enderdash returned an invalid response.",
      })
    }),
  withSettings
)

effectTest(
  "HTTP failures close the response body and preserve uncertain command outcomes",
  () =>
    Effect.gen(function* () {
      let closed = false
      const gateway = yield* makeEnderdashGateway(() =>
        Promise.resolve(
          new Response(
            new ReadableStream({
              cancel() {
                closed = true
              },
            }),
            { status: 503 }
          )
        )
      )
      const failure = yield* Effect.flip(gateway.execute(command))
      expect(failure).toMatchObject({ reason: "transport", uncertain: true })
      assert.equal(closed, true)
    }),
  withSettings
)

effectTest(
  "cancelling a read closes its body before the operation settles",
  () =>
    Effect.gen(function* () {
      const started = yield* Latch.make()
      const submit = yield* FiberSet.makeRuntime()
      let closed = false
      const gateway = yield* makeEnderdashGateway(() =>
        Promise.resolve(
          new Response(
            new ReadableStream(
              {
                pull() {
                  submit(started.open)
                },
                // The stream waits for an asynchronous cancel, so the flag changes after a yield.
                cancel: () =>
                  toPromise(
                    Effect.yieldNow.pipe(
                      Effect.andThen(
                        Effect.sync(() => {
                          closed = true
                        })
                      )
                    )
                  ),
              },
              { highWaterMark: 0 }
            )
          )
        )
      )
      const fiber = yield* Effect.forkChild(gateway.resolve("Player"))
      yield* started.await
      yield* Fiber.interrupt(fiber)
      const exit = yield* Fiber.await(fiber)
      assert.equal(Exit.isFailure(exit), true)
      assert.equal(closed, true)
    }),
  withSettings
)

effectTest(
  "oversized responses are rejected and close their reader",
  () =>
    Effect.gen(function* () {
      let closed = false
      const gateway = yield* makeEnderdashGateway(() =>
        Promise.resolve(
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new Uint8Array(1024 * 1024 + 1))
              },
              cancel() {
                closed = true
              },
            })
          )
        )
      )
      const failure = yield* Effect.flip(gateway.snapshot({ uuid: "uuid" }))
      expect(failure).toMatchObject({
        reason: "response",
        message: "Enderdash returned an oversized response.",
      })
      assert.equal(closed, true)
    }),
  withSettings
)

effectTest(
  "sequential command failure records completed commands without submitting later commands",
  () =>
    Effect.gen(function* () {
      const commands: Array<string> = []
      // The gateway takes a Promise-based fetcher, so the fake runs its decoding Effect here.
      const gateway = yield* makeEnderdashGateway((_url, init) =>
        toPromise(
          Effect.gen(function* () {
            const input = yield* decodeCommandBody(init.body)
            commands.push(input.command)
            return Response.json({
              ...executeResult,
              command: input.command,
              success: commands.length !== 2,
              error: commands.length === 2 ? "rejected" : null,
            })
          })
        )
      )
      const failure = yield* runFulfillmentCommands({
        commands: ["first {{uuid}}", "second", "third"],
        target: { uuid: "uuid", username: "Player" },
      }).pipe(Effect.provideService(EnderdashGateway, gateway), Effect.flip)
      expect(failure).toMatchObject({
        completedCommands: 1,
        commandIndex: 1,
        message:
          "Fulfillment failed after 1 completed commands. The failed command may require reconciliation.",
      })
      assert.deepEqual(commands, ["first uuid", "second"])
    }),
  withSettings
)

effectTest("configuration failures occur before contacting Enderdash", () =>
  Effect.gen(function* () {
    let contacted = false
    const gateway = yield* makeEnderdashGateway(() => {
      contacted = true
      return Promise.resolve(Response.json(executeResult))
    }).pipe(
      Effect.provideService(ShopSettings, {
        require: (binding) =>
          Effect.fail(
            ShopConfigurationError.make({
              binding,
              cause: new Error("missing"),
            })
          ),
      })
    )
    const failure = yield* Effect.flip(gateway.execute(command))
    expect(failure).toMatchObject({ binding: "ENDERDASH_BASE_URL" })
    assert.equal(contacted, false)
  })
)

effectTest(
  "interruption waits for response-body cleanup",
  () =>
    Effect.gen(function* () {
      const started = yield* Latch.make()
      const submit = yield* FiberSet.makeRuntime()
      const cancelling = yield* Latch.make()
      const closed = yield* Latch.make()
      const gateway = yield* makeEnderdashGateway(() =>
        Promise.resolve(
          new Response(
            new ReadableStream(
              {
                pull() {
                  submit(started.open)
                },
                // The stream API waits on a Promise, so cancellation runs the Latch wait here.
                cancel() {
                  submit(cancelling.open)
                  return toPromise(closed.await)
                },
              },
              { highWaterMark: 0 }
            )
          )
        )
      )
      const fiber = yield* Effect.forkChild(gateway.resolve("Player"))
      yield* started.await
      const interruption = yield* fiber.pipe(Fiber.interrupt, Effect.forkChild)
      yield* cancelling.await
      assertPending(fiber)
      yield* closed.open
      yield* Fiber.join(interruption)
    }),
  withSettings
)

effectTest(
  "a read times out before a transport that ignores abort returns and closes the late body",
  () =>
    Effect.gen(function* () {
      const started = yield* Latch.make()
      const submit = yield* FiberSet.makeRuntime()
      const response = yield* Deferred.make<Response>()
      // The fetcher returns a Promise, so it runs the wait for the test's response here.
      const gateway = yield* makeEnderdashGateway(() => {
        submit(started.open)
        return Deferred.await(response).pipe(toPromise)
      })
      const fiber = yield* gateway
        .resolve("Player")
        .pipe(Effect.result, Effect.forkChild)
      yield* started.await
      yield* TestClock.adjust("10 seconds")
      const outcome = yield* Fiber.join(fiber)
      assert.ok(Result.isFailure(outcome))
      assert.equal(outcome.failure._tag, "EnderdashError")
      assert.equal(outcome.failure.reason, "transport")
      assert.equal(outcome.failure.uncertain, false)
      const closed = yield* Latch.make()
      yield* Deferred.succeed(
        response,
        new Response(
          new ReadableStream({
            cancel() {
              submit(closed.open)
            },
          })
        )
      )
      yield* closed.await
    }),
  { layer: settings, testServices: true }
)

effectTest(
  "a late response after read cancellation is discarded and closed",
  () =>
    Effect.gen(function* () {
      const started = yield* Latch.make()
      const submit = yield* FiberSet.makeRuntime()
      const response = yield* Deferred.make<Response>()
      // The fetcher returns a Promise, so it runs the wait for the test's response here.
      const gateway = yield* makeEnderdashGateway(() => {
        submit(started.open)
        return Deferred.await(response).pipe(toPromise)
      })
      const fiber = yield* Effect.forkChild(gateway.resolve("Player"))
      yield* started.await
      yield* Fiber.interrupt(fiber)
      const closed = yield* Latch.make()
      yield* Deferred.succeed(
        response,
        new Response(
          new ReadableStream({
            cancel() {
              submit(closed.open)
            },
          })
        )
      )
      yield* closed.await
    }),
  withSettings
)

effectTest(
  "concurrent programs keep their Enderdash credentials and targets isolated",
  () =>
    Effect.gen(function* () {
      const requests: Array<{
        key: string | null
        body: RequestInit["body"]
      }> = []
      const fetcher = (_url: string, init: RequestInit) => {
        requests.push({
          key: new Headers(init.headers).get("X-API-Key"),
          body: init.body,
        })
        return Promise.resolve(Response.json({ ...envelope, lookup: null }))
      }
      yield* Effect.forEach(
        ["first", "second"],
        (request) =>
          makeEnderdashGateway(fetcher).pipe(
            Effect.provideService(ShopSettings, {
              require: (binding) =>
                Effect.succeed(
                  binding === "ENDERDASH_BASE_URL"
                    ? "https://dashboard.example"
                    : `${request}:${binding}`
                ),
            }),
            Effect.flatMap((gateway) => gateway.resolve("Player"))
          ),
        { concurrency: "unbounded" }
      )
      const received = yield* Effect.forEach(
        requests,
        (request) =>
          decodeTargetBody(request.body).pipe(
            Effect.map(({ organizationId }) => ({
              key: request.key,
              organizationId,
            }))
          ),
        { concurrency: "unbounded" }
      )
      assert.equal(received.length, 2)
      assert.deepEqual(
        new Set(received),
        new Set([
          {
            key: "first:ENDERDASH_API_KEY",
            organizationId: "first:ENDERDASH_ORGANIZATION_ID",
          },
          {
            key: "second:ENDERDASH_API_KEY",
            organizationId: "second:ENDERDASH_ORGANIZATION_ID",
          },
        ])
      )
    })
)

for (const phase of ["headers", "body"]) {
  effectTest(
    `the complete command deadline includes pending ${phase} without retrying`,
    () =>
      Effect.gen(function* () {
        const started = yield* Latch.make()
        const submit = yield* FiberSet.makeRuntime()
        let requests = 0
        let aborted = false
        const closing = yield* Latch.make()
        const closed = yield* Latch.make()
        // The fetcher returns a Promise. The headers phase waits for the abort signal through
        // Effect.callback, and the body phase answers with a stream that never ends.
        const gateway = yield* makeEnderdashGateway((_url, init) =>
          toPromise(
            Effect.gen(function* () {
              requests++
              if (phase === "headers")
                return yield* Effect.callback<Response>((resume) => {
                  init.signal?.addEventListener(
                    "abort",
                    () => {
                      aborted = true
                      // Interruption rejects the Promise, as an aborted fetch does.
                      resume(Effect.interrupt)
                    },
                    { once: true }
                  )
                  submit(started.open)
                })
              return new Response(
                new ReadableStream(
                  {
                    pull() {
                      submit(started.open)
                    },
                    cancel() {
                      aborted = init.signal?.aborted === true
                      submit(closing.open)
                      return toPromise(closed.await)
                    },
                  },
                  { highWaterMark: 0 }
                )
              )
            })
          )
        )
        const fiber = yield* gateway
          .execute(command)
          .pipe(Effect.result, Effect.forkChild)
        yield* started.await
        yield* TestClock.adjust("9 seconds")
        assert.equal(aborted, false)
        yield* TestClock.adjust("1 second")
        if (phase === "body") {
          yield* closing.await
          // The deadline ended the read, but the stream still owns the reader.
          assertPending(fiber)
          yield* closed.open
        }
        const outcome = yield* Fiber.join(fiber)
        assert.ok(Result.isFailure(outcome))
        assert.equal(outcome.failure._tag, "EnderdashError")
        assert.equal(outcome.failure.reason, "transport")
        assert.equal(outcome.failure.uncertain, true)
        assert.equal(requests, 1)
        assert.equal(aborted, true)
      }),
    { layer: settings, testServices: true }
  )
}

effectTest(
  "a response that arrives after the deadline is closed and reported as uncertain",
  () =>
    Effect.gen(function* () {
      const started = yield* Latch.make()
      const submit = yield* FiberSet.makeRuntime()
      const response = yield* Deferred.make<Response>()
      let bodyClosed = false
      // The fetcher ignores the abort signal, like a transport that answers late.
      const gateway = yield* makeEnderdashGateway(() => {
        submit(started.open)
        return Deferred.await(response).pipe(toPromise)
      })
      const fiber = yield* gateway
        .execute(command)
        .pipe(Effect.result, Effect.forkChild)
      yield* started.await
      yield* TestClock.adjust("10 seconds")
      yield* Deferred.succeed(
        response,
        new Response(
          new ReadableStream({
            cancel() {
              bodyClosed = true
            },
          })
        )
      )
      const outcome = yield* Fiber.join(fiber)
      assert.ok(Result.isFailure(outcome))
      assert.equal(outcome.failure._tag, "EnderdashError")
      assert.equal(outcome.failure.reason, "transport")
      assert.equal(outcome.failure.uncertain, true)
      assert.equal(bodyClosed, true)
    }),
  { layer: settings, testServices: true }
)

effectTest(
  "an empty successful command response remains an uncertain response failure",
  () =>
    Effect.gen(function* () {
      let attempts = 0
      const gateway = yield* makeEnderdashGateway(() => {
        attempts++
        return Promise.resolve(new Response(null, { status: 204 }))
      })
      const outcome = yield* gateway.execute(command).pipe(Effect.result)
      assert.equal(attempts, 1)
      assert.ok(Result.isFailure(outcome))
      assert.equal(outcome.failure._tag, "EnderdashError")
      assert.equal(outcome.failure.reason, "response")
      assert.equal(outcome.failure.uncertain, true)
    }),
  withSettings
)
