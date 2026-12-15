import { drizzle } from "drizzle-orm/d1"
import { Result } from "effect"

import * as schema from "@/lib/server/schema"
import { ShopConfigurationError } from "@/lib/server/shop-services"
import { getD1Database } from "@/lib/server/worker-env"

export function getDb() {
  return Result.flatMap(getD1Database(), (db) =>
    Result.try({
      try: () => drizzle(db, { schema }),
      catch: (cause) => ShopConfigurationError.make({ binding: "DB", cause }),
    })
  )
}
