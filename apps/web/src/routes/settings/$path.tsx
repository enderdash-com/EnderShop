import { viewPaths } from "@better-auth-ui/core"
import { createFileRoute, notFound } from "@tanstack/react-router"
import { Struct } from "effect"

import { SettingsPage } from "@/components/pages/settings-page"

export const Route = createFileRoute("/settings/$path")({
  loader({ params: { path } }) {
    if (
      !Struct.keys(viewPaths.settings).some(
        (view) => viewPaths.settings[view] === path
      )
    ) {
      return notFound()
    }
    return undefined
  },
  component: SettingsPage,
})
