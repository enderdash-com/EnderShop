import { viewPaths } from "@better-auth-ui/core"
import { createFileRoute, notFound } from "@tanstack/react-router"
import { Struct } from "effect"

import { SettingsPage } from "@/components/pages/settings-page"

export const Route = createFileRoute("/settings/$path")({
  beforeLoad({ params: { path } }) {
    if (
      !Struct.keys(viewPaths.settings).some(
        (view) => viewPaths.settings[view] === path
      )
    ) {
      // oxlint-disable-next-line effect-native/no-throw -- TanStack Router handles a thrown notFound() in beforeLoad
      throw notFound()
    }
  },
  component: SettingsPage,
})
