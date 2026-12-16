import { createFileRoute, redirect } from "@tanstack/react-router"

export const Route = createFileRoute("/settings/")({
  loader() {
    return redirect({
      to: "/settings/$path",
      params: { path: "account" },
    })
  },
})
