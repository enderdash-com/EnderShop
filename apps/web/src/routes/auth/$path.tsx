import { viewPaths } from "@better-auth-ui/core"
import { createFileRoute, redirect } from "@tanstack/react-router"

import { AuthPage } from "@/components/pages/auth-page"

export const Route = createFileRoute("/auth/$path")({
  beforeLoad({ params: { path } }) {
    // oxlint-disable-next-line effecttsgo/prefer-effect-record -- Better Auth UI view paths are an interface with optional keys, which Record.values does not accept.
    if (!Object.values(viewPaths.auth).includes(path)) {
      throw redirect({ to: "/" })
    }
  },
  component: AuthPage,
})
