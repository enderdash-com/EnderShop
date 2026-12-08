import { viewPaths } from "@better-auth-ui/core"
import { createFileRoute, notFound } from "@tanstack/react-router"

import { SettingsPage } from "@/components/pages/settings-page"

export const Route = createFileRoute("/settings/$path")({
  beforeLoad({ params: { path } }) {
    // oxlint-disable-next-line effecttsgo/prefer-effect-record -- Better Auth UI view paths are an interface with optional keys, which Record.values does not accept.
    if (!Object.values(viewPaths.settings).includes(path)) {
      throw notFound()
    }
  },
  component: SettingsPage,
})
