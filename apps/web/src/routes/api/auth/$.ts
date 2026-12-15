import { createFileRoute } from "@tanstack/react-router"
import { Result } from "effect"

import { auth } from "@/lib/server/auth"

function handleAuth({ request }: { request: Request }) {
  if (Result.isFailure(auth)) {
    return new Response("Authentication unavailable", {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    })
  }
  return auth.success.handler(request)
}

export const Route = createFileRoute("/api/auth/$")({
  server: {
    handlers: {
      GET: handleAuth,
      POST: handleAuth,
    },
  },
})
