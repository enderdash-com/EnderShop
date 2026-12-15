import { createFileRoute, redirect } from "@tanstack/react-router"

export const Route = createFileRoute("/settings/")({
  beforeLoad() {
    // oxlint-disable-next-line effect-native/no-throw -- TanStack Router handles a thrown redirect() in beforeLoad
    throw redirect({ to: "/settings/$path", params: { path: "account" } })
  },
})
