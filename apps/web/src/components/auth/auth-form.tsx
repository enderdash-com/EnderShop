"use client"

import {
  DEFAULT_ADDITIONAL_FIELD_VALIDATION_DEBOUNCE_MS,
  getFormFieldErrors,
  normalizeAuthFormServerError,
  validateAdditionalFieldRequired,
  validateAdditionalFieldValue,
} from "@better-auth-ui/core"
import type {
  AdditionalField as AdditionalFieldConfig,
  AdditionalFieldFormValue,
} from "@better-auth-ui/core"
import { useAtomSet } from "@effect/atom-react"
import { createFormHook, createFormHookContexts } from "@tanstack/react-form"
import type { AnyFormApi } from "@tanstack/react-form"
import { Button } from "@workspace/ui/components/button"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui/components/field"
import { Input } from "@workspace/ui/components/input"
import { Spinner } from "@workspace/ui/components/spinner"
import { Effect, Schema } from "effect"
import { Atom } from "effect/reactivity"
import { useRef } from "react"
import type { ComponentProps, FormEvent, ReactNode } from "react"

import {
  appRuntime,
  ClientOperationError,
  tryClientPromise,
} from "@/lib/atom-runtime"

import { AdditionalField } from "./additional-field"
import type { AdditionalFieldProps } from "./additional-field"

const { fieldContext, formContext, useFieldContext, useFormContext } =
  createFormHookContexts()

const DEFAULT_AUTH_FORM_SERVER_ERROR = "Unable to submit this form. Try again."

export function focusFirstInvalidAuthFormControl(form: HTMLFormElement) {
  requestAnimationFrame(() => {
    form
      .querySelector<HTMLElement>(
        '[aria-invalid="true"]:not([disabled]), :invalid:not([disabled])'
      )
      ?.focus()
  })
}

function AuthFormFieldError({ id }: { id?: string }) {
  const field = useFieldContext<unknown>()
  const isInvalid = field.state.meta.isTouched && !field.state.meta.isValid

  if (!isInvalid) return null

  const errors = getFormFieldErrors(field.state.meta.errors)

  return errors.length > 0 ? <FieldError id={id} errors={errors} /> : null
}

function AuthFormServerError() {
  const form = useFormContext()

  return (
    <form.Subscribe selector={(state) => state.errorMap.onServer}>
      {(error) => {
        const formError =
          error && typeof error === "object" && "form" in error
            ? error.form
            : error
        const errors = getFormFieldErrors(formError ? [formError] : [])
        return errors.length > 0 ? <FieldError errors={errors} /> : null
      }}
    </form.Subscribe>
  )
}

export function setAuthFormServerError(
  form: AnyFormApi,
  error: unknown,
  fallbackMessage: string
) {
  const normalized = normalizeAuthFormServerError(error, fallbackMessage)
  form.setErrorMap({
    onServer: {
      fields: normalized.fields ?? {},
      form: normalized.form,
    },
  })
}

export function clearAuthFormServerError(form: AnyFormApi) {
  form.setErrorMap({ onServer: { fields: {} } })
}

export function clearAuthFormFieldServerError(
  form: AnyFormApi,
  fieldName: string
) {
  form.setErrorMap({ onServer: undefined })
  if (!fieldName) return

  const fieldMeta = form.getFieldMeta(fieldName as never)
  if (!fieldMeta?.errorMap.onServer) return

  form.setFieldMeta(fieldName as never, (current = fieldMeta) => {
    const errorMap = { ...current.errorMap }
    const errorSourceMap = { ...current.errorSourceMap }
    delete errorMap.onServer
    delete errorSourceMap.onServer
    return { ...current, errorMap, errorSourceMap }
  })
}

export const submitAuthForm = Effect.fn("submitAuthForm")(function* (
  form: AnyFormApi,
  serverErrorMessage = DEFAULT_AUTH_FORM_SERVER_ERROR
) {
  clearAuthFormServerError(form)
  return yield* tryClientPromise("Form submission", () =>
    form.handleSubmit()
  ).pipe(
    Effect.map(() => form.state.isValid),
    Effect.catch((error) =>
      Effect.sync(() => {
        if (!form.state.errorMap.onServer) {
          const failure = error.cause
          setAuthFormServerError(
            form,
            Schema.is(ClientOperationError)(failure) ? failure.cause : failure,
            serverErrorMessage
          )
        }
        return false
      })
    )
  )
})

/**
 * Submits an auth form, focuses the first invalid control when validation
 * fails and then calls `onSettled`. Forms on one page submit independently,
 * and a submission finishes even when its form unmounts.
 */
const authFormSubmitAtom = appRuntime
  .fn(
    ({
      form,
      onInvalid,
      onSettled,
      serverErrorMessage,
    }: {
      readonly form: AnyFormApi
      readonly onInvalid: () => void
      readonly onSettled: () => void
      readonly serverErrorMessage: string
    }) =>
      submitAuthForm(form, serverErrorMessage).pipe(
        Effect.tap((isValid) =>
          Effect.sync(() => {
            if (!isValid) onInvalid()
          })
        ),
        Effect.ensuring(Effect.sync(onSettled))
      ),
    { concurrent: true }
  )
  .pipe(Atom.keepAlive)

/**
 * Makes an atom that runs a Better Auth mutation for a form's `onSubmit`.
 * The mutation reports its own errors through its configured handler, so the
 * atom ignores them. Set it with `useAtomSet(atom, { mode: "promise" })`. The
 * mutation finishes even when the form unmounts.
 */
export function makeAuthMutationAtom() {
  return appRuntime
    .fn(({ mutate }: { readonly mutate: () => Promise<unknown> }) =>
      Effect.tryPromise(mutate).pipe(
        Effect.catch(() => Effect.logDebug("Auth mutation failed"))
      )
    )
    .pipe(Atom.keepAlive)
}

type AuthFormRootProps = Omit<ComponentProps<"form">, "onSubmit"> & {
  onBeforeSubmit?: () => void
  serverErrorMessage?: string
}

function AuthFormRoot({
  children,
  onBeforeSubmit,
  onInput,
  serverErrorMessage = DEFAULT_AUTH_FORM_SERVER_ERROR,
  ...props
}: AuthFormRootProps) {
  const form = useFormContext()
  const submittingRef = useRef(false)
  const submitForm = useAtomSet(authFormSubmitAtom)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submittingRef.current || form.state.isSubmitting) return

    const formElement = event.currentTarget
    onBeforeSubmit?.()
    submittingRef.current = true
    submitForm({
      form,
      onInvalid: () => focusFirstInvalidAuthFormControl(formElement),
      onSettled: () => {
        submittingRef.current = false
      },
      serverErrorMessage,
    })
  }

  return (
    <form
      {...props}
      onInvalid={(event) =>
        focusFirstInvalidAuthFormControl(event.currentTarget)
      }
      onInput={(event) => {
        const target = event.target
        const fieldName =
          target instanceof HTMLInputElement ||
          target instanceof HTMLSelectElement ||
          target instanceof HTMLTextAreaElement
            ? target.name
            : ""
        clearAuthFormFieldServerError(form, fieldName)
        onInput?.(event)
      }}
      onSubmit={submit}
    >
      {children}
    </form>
  )
}

type AuthFormTextFieldProps = Omit<
  ComponentProps<typeof Input>,
  "name" | "onBlur" | "onChange" | "value"
> & {
  description?: ReactNode
  label: ReactNode
}

function AuthFormTextField({
  description,
  id,
  label,
  ...props
}: AuthFormTextFieldProps) {
  const field = useFieldContext<string>()
  const form = useFormContext()
  const isInvalid = isAuthFormFieldInvalid(field.state.meta)
  const inputId = id ?? field.name

  return (
    <Field data-invalid={isInvalid}>
      <FieldLabel htmlFor={inputId}>{label}</FieldLabel>
      <Input
        {...props}
        aria-busy={field.state.meta.isValidating || undefined}
        aria-invalid={isInvalid}
        id={inputId}
        name={field.name}
        onBlur={field.handleBlur}
        onChange={(event) => {
          clearAuthFormFieldServerError(form, field.name)
          field.handleChange(event.target.value)
        }}
        value={field.state.value}
      />
      {description ? <FieldDescription>{description}</FieldDescription> : null}
      <AuthFormFieldError />
    </Field>
  )
}

function AuthFormSubmitButton({
  children,
  disabled,
  isPending,
  ...props
}: ComponentProps<typeof Button> & { isPending?: boolean }) {
  const form = useFormContext()

  return (
    <form.Subscribe
      selector={(state) => [state.isSubmitting, state.isValidating] as const}
    >
      {([isSubmitting, isValidating]) => (
        <Button
          {...props}
          aria-busy={isPending || isSubmitting || undefined}
          aria-disabled={
            disabled || isPending || isSubmitting || isValidating || undefined
          }
          disabled={disabled || isPending || isSubmitting || isValidating}
          type="submit"
        >
          {isPending || isSubmitting ? (
            <Spinner data-icon="inline-start" />
          ) : null}
          {children}
        </Button>
      )}
    </form.Subscribe>
  )
}

type AuthFormAdditionalFieldProps = Omit<
  AdditionalFieldProps,
  "errors" | "isInvalid" | "name" | "onBlur" | "onChange" | "value"
>

function AuthFormAdditionalField(props: AuthFormAdditionalFieldProps) {
  const field = useFieldContext<AdditionalFieldFormValue>()
  const form = useFormContext()
  const isInvalid = isAuthFormFieldInvalid(field.state.meta)

  return (
    <AdditionalField
      {...props}
      errors={
        isInvalid ? getFormFieldErrors(field.state.meta.errors) : undefined
      }
      isInvalid={isInvalid}
      name={field.name}
      onBlur={field.handleBlur}
      onChange={(value) => {
        clearAuthFormFieldServerError(form, field.name)
        field.handleChange(value)
      }}
      value={field.state.value}
    />
  )
}

export const {
  useAppForm: useAuthForm,
  withFieldGroup: withAuthFieldGroup,
  withForm: withAuthForm,
} = createFormHook({
  fieldComponents: {
    AuthFormAdditionalField,
    AuthFormFieldError,
    AuthFormTextField,
  },
  fieldContext,
  formComponents: {
    AuthFormRoot,
    AuthFormServerError,
    AuthFormSubmitButton,
  },
  formContext,
})

export function isAuthFormFieldInvalid({
  isTouched,
  isValid,
}: {
  isTouched: boolean
  isValid: boolean
}) {
  return isTouched && !isValid
}

export function getAuthAdditionalFieldValidators(
  field: AdditionalFieldConfig,
  requiredMessage: string
) {
  return {
    onChange: ({ value }: { value: AdditionalFieldFormValue }) =>
      validateAdditionalFieldRequired(field, value, requiredMessage),
    ...(field.validate
      ? {
          onChangeAsync: ({ value }: { value: AdditionalFieldFormValue }) =>
            validateAdditionalFieldValue(field, value),
          onChangeAsyncDebounceMs:
            field.validateDebounceMs ??
            DEFAULT_ADDITIONAL_FIELD_VALIDATION_DEBOUNCE_MS,
        }
      : {}),
  }
}
