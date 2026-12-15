import { viewPaths } from "@better-auth-ui/core"
import { createFileRoute, redirect } from "@tanstack/react-router"
import { Struct } from "effect"

import { AuthPage } from "@/components/pages/auth-page"

export const Route = createFileRoute("/auth/$path")({
  beforeLoad({ params: { path } }) {
    if (
      !Struct.keys(viewPaths.auth).some((view) => viewPaths.auth[view] === path)
    ) {
      redirect({ throw: true, to: "/" })
    }
  },
  component: AuthPage,
})
