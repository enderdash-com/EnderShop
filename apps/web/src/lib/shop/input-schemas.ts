import { Schema } from "effect"

const usernamePattern = /^[A-Za-z0-9_]{3,16}$/u

export const saveProfileSchema = Schema.Struct({
  minecraftUsername: Schema.Trim.check(
    Schema.isPattern(usernamePattern, {
      message: "Use 3-16 characters: letters, numbers, or underscores.",
    })
  ),
})

export const startCheckoutSchema = Schema.Struct({
  expectedUuid: Schema.String.check(Schema.isMinLength(1)),
  productId: Schema.String.check(Schema.isMinLength(1)),
})

export const checkoutSessionId = Schema.String.check(
  Schema.isMaxLength(255),
  Schema.isPattern(/^cs_[A-Za-z0-9_]+$/u)
)
