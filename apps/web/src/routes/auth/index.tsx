import { createFileRoute, redirect } from "@tanstack/react-router"

export const Route = createFileRoute("/auth/")({
  beforeLoad() {
    redirect({ throw: true, to: "/auth/$path", params: { path: "sign-in" } })
  },
})
