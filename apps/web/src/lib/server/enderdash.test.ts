import { expect } from "bun:test"
import assert from "node:assert/strict"

import { Effect, Exit, Fiber, Layer, Result, Schema } from "effect"
import { TestClock } from "effect/testing"

import { effectTest } from "@/tests/effect-test"

import { EnderdashGateway, makeEnderdashGateway } from "./enderdash"
import { runFulfillmentCommands } from "./fulfillment"
import { ShopConfigurationError, ShopSettings } from "./shop-services"

function jsonBody(body: RequestInit["body"]): unknown {
  assert.ok(typeof body === "string")
  return JSON.parse(body)
}

const decodeCommandBody = Schema.decodeUnknownSync(
  Schema.Struct({ command: Schema.String })
)
const decodeTargetBody = Schema.decodeUnknownSync(
  Schema.Struct({ organizationId: Schema.String })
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
      const gateway = makeEnderdashGateway((url, init) => {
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
      assert.deepEqual(
        requests.map((request) => jsonBody(request.init.body)),
        [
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
        ]
      )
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
      const gateway = makeEnderdashGateway(() => {
        attempts++
        return Promise.reject(new Error("lost connection"))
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
      const rejected = makeEnderdashGateway(() =>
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
      const invalid = makeEnderdashGateway(() =>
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
      const gateway = makeEnderdashGateway(() =>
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
      let reading!: () => void
      const started = new Promise<void>((resolve) => {
        reading = resolve
      })
      let closed = false
      const gateway = makeEnderdashGateway(() =>
        Promise.resolve(
          new Response(
            new ReadableStream(
              {
                pull() {
                  reading()
                },
                async cancel() {
                  await Promise.resolve()
                  closed = true
                },
              },
              { highWaterMark: 0 }
            )
          )
        )
      )
      const fiber = yield* Effect.forkChild(gateway.resolve("Player"))
      yield* Effect.promise(() => started)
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
      const gateway = makeEnderdashGateway(() =>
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
      const gateway = makeEnderdashGateway((_url, init) => {
        const input = decodeCommandBody(jsonBody(init.body))
        commands.push(input.command)
        return Promise.resolve(
          Response.json({
            ...executeResult,
            command: input.command,
            success: commands.length !== 2,
            error: commands.length === 2 ? "rejected" : null,
          })
        )
      })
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
    const gateway = makeEnderdashGateway(() => {
      contacted = true
      return Promise.resolve(Response.json(executeResult))
    })
    const result = gateway.execute(command).pipe(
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
    const failure = yield* Effect.flip(result)
    expect(failure).toMatchObject({ binding: "ENDERDASH_BASE_URL" })
    assert.equal(contacted, false)
  })
)

effectTest(
  "interruption waits for response-body cleanup",
  () =>
    Effect.gen(function* () {
      let reading!: () => void
      let close!: () => void
      let cancel!: () => void
      const started = new Promise<void>((resolve) => {
        reading = resolve
      })
      const cancelling = new Promise<void>((resolve) => {
        cancel = resolve
      })
      const closed = new Promise<void>((resolve) => {
        close = resolve
      })
      const gateway = makeEnderdashGateway(() =>
        Promise.resolve(
          new Response(
            new ReadableStream(
              {
                pull() {
                  reading()
                },
                cancel() {
                  cancel()
                  return closed
                },
              },
              { highWaterMark: 0 }
            )
          )
        )
      )
      const fiber = yield* Effect.forkChild(gateway.resolve("Player"))
      yield* Effect.promise(() => started)
      const interruption = yield* fiber.pipe(Fiber.interrupt, Effect.forkChild)
      yield* Effect.promise(() => cancelling)
      assert.equal(fiber.pollUnsafe(), undefined)
      close()
      yield* Fiber.join(interruption)
    }),
  withSettings
)

effectTest(
  "a late response after read cancellation is discarded and closed",
  () =>
    Effect.gen(function* () {
      let start!: () => void
      let finish!: (response: Response) => void
      const started = new Promise<void>((resolve) => {
        start = resolve
      })
      const pending = new Promise<Response>((resolve) => {
        finish = resolve
      })
      const gateway = makeEnderdashGateway(() => {
        start()
        return pending
      })
      const fiber = yield* Effect.forkChild(gateway.resolve("Player"))
      yield* Effect.promise(() => started)
      yield* Fiber.interrupt(fiber)
      let close!: () => void
      const closed = new Promise<void>((resolve) => {
        close = resolve
      })
      finish(
        new Response(
          new ReadableStream({
            cancel() {
              close()
            },
          })
        )
      )
      yield* Effect.promise(() => closed)
    }),
  withSettings
)

effectTest(
  "concurrent programs keep their Enderdash credentials and targets isolated",
  () =>
    Effect.gen(function* () {
      const received: Array<{ key: string | null; organizationId: string }> = []
      const gateway = makeEnderdashGateway((_url, init) => {
        received.push({
          key: new Headers(init.headers).get("X-API-Key"),
          organizationId: decodeTargetBody(jsonBody(init.body)).organizationId,
        })
        return Promise.resolve(Response.json({ ...envelope, lookup: null }))
      })
      yield* Effect.forEach(
        ["first", "second"],
        (request) =>
          gateway.resolve("Player").pipe(
            Effect.provideService(ShopSettings, {
              require: (binding) =>
                Effect.succeed(
                  binding === "ENDERDASH_BASE_URL"
                    ? "https://dashboard.example"
                    : `${request}:${binding}`
                ),
            })
          ),
        { concurrency: "unbounded" }
      )
      assert.deepEqual(
        received.sort((left, right) =>
          String(left.key).localeCompare(String(right.key))
        ),
        [
          {
            key: "first:ENDERDASH_API_KEY",
            organizationId: "first:ENDERDASH_ORGANIZATION_ID",
          },
          {
            key: "second:ENDERDASH_API_KEY",
            organizationId: "second:ENDERDASH_ORGANIZATION_ID",
          },
        ]
      )
    })
)

for (const phase of ["headers", "body"]) {
  effectTest(
    `the complete command deadline includes pending ${phase} without retrying`,
    () =>
      Effect.gen(function* () {
        let start!: () => void
        const started = new Promise<void>((resolve) => {
          start = resolve
        })
        let requests = 0
        let aborted = false
        let bodyClosed = false
        const gateway = makeEnderdashGateway(async (_url, init) => {
          requests++
          if (phase === "headers")
            return new Promise<Response>((_resolve, reject) => {
              init.signal?.addEventListener(
                "abort",
                () => {
                  aborted = true
                  reject(new Error("deadline"))
                },
                { once: true }
              )
              start()
            })
          return new Response(
            new ReadableStream(
              {
                pull() {
                  start()
                },
                cancel() {
                  aborted = init.signal?.aborted === true
                  bodyClosed = true
                },
              },
              { highWaterMark: 0 }
            )
          )
        })
        const fiber = yield* gateway
          .execute(command)
          .pipe(Effect.result, Effect.forkChild)
        yield* Effect.promise(() => started)
        yield* TestClock.adjust("9 seconds")
        assert.equal(aborted, false)
        yield* TestClock.adjust("1 second")
        const outcome = yield* Fiber.join(fiber)
        assert.ok(Result.isFailure(outcome))
        assert.equal(outcome.failure._tag, "EnderdashError")
        assert.equal(outcome.failure.reason, "transport")
        assert.equal(outcome.failure.uncertain, true)
        assert.equal(requests, 1)
        assert.equal(aborted, true)
        if (phase === "body") assert.equal(bodyClosed, true)
      }),
    { layer: settings, testServices: true }
  )
}

effectTest(
  "a response that arrives after the deadline is closed and reported as uncertain",
  () =>
    Effect.gen(function* () {
      let start!: () => void
      const started = new Promise<void>((resolve) => {
        start = resolve
      })
      let respond!: (response: Response) => void
      let bodyClosed = false
      // The fetcher ignores the abort signal, like a transport that answers late.
      const gateway = makeEnderdashGateway(
        () =>
          new Promise<Response>((resolve) => {
            respond = resolve
            start()
          })
      )
      const fiber = yield* gateway
        .execute(command)
        .pipe(Effect.result, Effect.forkChild)
      yield* Effect.promise(() => started)
      yield* TestClock.adjust("10 seconds")
      respond(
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
      const gateway = makeEnderdashGateway(() => {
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
