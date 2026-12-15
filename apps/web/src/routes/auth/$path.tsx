import { viewPaths } from "@better-auth-ui/core"
import { createFileRoute, redirect } from "@tanstack/react-router"
import { Struct } from "effect"

import { AuthPage } from "@/components/pages/auth-page"

export const Route = createFileRoute("/auth/$path")({
  beforeLoad({ params: { path } }) {
    if (
      !Struct.keys(viewPaths.auth).some((view) => viewPaths.auth[view] === path)
    ) {
      // oxlint-disable-next-line effect-native/no-throw -- TanStack Router handles a thrown redirect() in beforeLoad
      throw redirect({ to: "/" })
    }
  },
  component: AuthPage,
})
