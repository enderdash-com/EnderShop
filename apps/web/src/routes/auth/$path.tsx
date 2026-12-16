import { viewPaths } from "@better-auth-ui/core"
import { createFileRoute, redirect } from "@tanstack/react-router"
import { Struct } from "effect"
import { lazy } from "react"

export const Route = createFileRoute("/auth/$path")({
  // A redirect must not leave the component import pending across Worker requests.
  codeSplitGroupings: [],
  loader({ params: { path } }) {
    if (
      !Struct.keys(viewPaths.auth).some((view) => viewPaths.auth[view] === path)
    ) {
      return redirect({ to: "/" })
    }
    return undefined
  },
  component: lazy(() => import("@/components/pages/auth-page")),
})
