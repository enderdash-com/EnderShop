import { Link } from "@tanstack/react-router"

import { Logo } from "@/components/logo"
import { ModeToggle } from "@/components/mode-toggle"
import { UserMenu } from "@/components/UserMenu"

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-border/70 bg-background/85 backdrop-blur-sm supports-backdrop-filter:bg-background/70">
      <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3 p-4 sm:gap-4 sm:px-6">
        <Link className="transition-opacity hover:opacity-80" to="/">
          <Logo />
        </Link>
        <div className="flex items-center gap-2">
          <UserMenu />
          <ModeToggle />
        </div>
      </div>
    </header>
  )
}
