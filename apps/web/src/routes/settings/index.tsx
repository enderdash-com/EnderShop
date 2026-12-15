import { createFileRoute, redirect } from "@tanstack/react-router"

export const Route = createFileRoute("/settings/")({
  beforeLoad() {
    redirect({
      throw: true,
      to: "/settings/$path",
      params: { path: "account" },
    })
  },
})
