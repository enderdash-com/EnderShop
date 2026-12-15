import { fileToAvatarDataUrl } from "@better-auth-ui/core"
import { useAuth, useSession, useUpdateUser } from "@better-auth-ui/react"
import { useAtomSet } from "@effect/atom-react"
import { Button, buttonVariants } from "@workspace/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu"
import { Field, FieldLabel } from "@workspace/ui/components/field"
import { Spinner } from "@workspace/ui/components/spinner"
import { cn } from "cn"
import { Console, Effect } from "effect"
import { Atom } from "effect/reactivity"
import { Trash2, Upload } from "lucide-react"
import { useRef, useState } from "react"
import type { ChangeEvent } from "react"
import { toast } from "sonner"

import { UserAvatar } from "@/components/auth/user/user-avatar"
import {
  ClientOperationError,
  appRuntime,
  tryClientPromise,
} from "@/lib/atom-runtime"

export type ChangeAvatarProps = {
  className?: string
}

type AvatarSettings = ReturnType<typeof useAuth>["avatar"]

/**
 * Resizes and stores a new avatar, then passes its URL to `updateImage`.
 * A failure is logged and reported through `onFailed`. `onSettled` runs after
 * either outcome. The upload finishes even when the settings page unmounts.
 */
const avatarUploadAtom = appRuntime
  .fn(
    ({
      avatar,
      file,
      onFailed,
      onSettled,
      updateImage,
    }: {
      readonly avatar: AvatarSettings
      readonly file: File
      readonly onFailed: () => void
      readonly onSettled: () => void
      readonly updateImage: (image: string) => void
    }) =>
      Effect.gen(function* () {
        const resized = yield* tryClientPromise("Avatar resize", () =>
          avatar.resize(file, avatar.size, avatar.extension)
        )
        const upload = avatar.upload
        const uploaded = upload
          ? yield* tryClientPromise("Avatar upload", () => upload(resized))
          : undefined
        const image =
          uploaded ||
          (yield* tryClientPromise("Avatar encoding", () =>
            fileToAvatarDataUrl(resized)
          ))

        yield* Effect.try({
          try: () => {
            updateImage(image)
          },
          catch: (cause) =>
            ClientOperationError.make({ operation: "Avatar update", cause }),
        })
      }).pipe(
        Effect.catchTag("ClientOperationError", (error) =>
          Console.error(
            "[Better Auth UI] Image operation failed",
            error.cause
          ).pipe(Effect.andThen(Effect.sync(onFailed)))
        ),
        Effect.andThen(Effect.sync(onSettled))
      ),
    { concurrent: true }
  )
  .pipe(Atom.keepAlive)

/**
 * Deletes the stored avatar file after the user record dropped it, then calls
 * `onDeleted`. `onDeleting` reports whether the file deletion runs. A failed
 * deletion rejects with a `ClientOperationError`.
 */
const avatarDeleteAtom = appRuntime
  .fn(
    ({
      avatar,
      image,
      onDeleted,
      onDeleting,
    }: {
      readonly avatar: AvatarSettings
      readonly image: string | null | undefined
      readonly onDeleted: () => void
      readonly onDeleting: (isDeleting: boolean) => void
    }) =>
      Effect.gen(function* () {
        if (image) {
          onDeleting(true)
          yield* tryClientPromise("Avatar deletion", () =>
            Promise.resolve(avatar.delete?.(image))
          ).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                onDeleting(false)
              })
            )
          )
        }

        onDeleted()
      })
  )
  .pipe(Atom.keepAlive)

export function ChangeAvatar({ className }: ChangeAvatarProps) {
  const { authClient, localization, avatar } = useAuth()
  const { data: session } = useSession(authClient)

  const { mutate: updateUser, isPending: updatePending } =
    useUpdateUser(authClient)

  const uploadAvatar = useAtomSet(avatarUploadAtom)
  const deleteAvatar = useAtomSet(avatarDeleteAtom, { mode: "promise" })

  const fileInputRef = useRef<HTMLInputElement>(null)
  const [isUploading, setIsUploading] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)

  const isPending = updatePending || isUploading || isDeleting

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return

    e.target.value = ""

    setIsUploading(true)

    uploadAvatar({
      avatar,
      file,
      onFailed: () => {
        toast.error(localization.errors.imageUploadFailed)
      },
      onSettled: () => {
        setIsUploading(false)
      },
      updateImage: (image) => {
        updateUser(
          { image },
          {
            onSuccess: () =>
              toast.success(localization.settings.avatarChangedSuccess),
          }
        )
      },
    })
  }

  function handleDelete() {
    const currentImage = session?.user.image

    updateUser(
      { image: null },
      {
        onSuccess: () =>
          deleteAvatar({
            avatar,
            image: currentImage,
            onDeleted: () => {
              toast.success(localization.settings.avatarDeletedSuccess)
            },
            onDeleting: setIsDeleting,
          }),
      }
    )
  }

  return (
    <Field className={className}>
      <FieldLabel>{localization.settings.avatar}</FieldLabel>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleFileChange}
      />

      <div className="flex items-center gap-4">
        <Button
          type="button"
          variant="ghost"
          className="h-auto w-auto rounded-full p-0"
          disabled={isPending}
          onClick={() => fileInputRef.current?.click()}
        >
          <UserAvatar className="size-12" isPending={isPending} />
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger
            className={cn(buttonVariants({ variant: "secondary", size: "sm" }))}
            disabled={!session || isPending}
          >
            {isPending && <Spinner />}

            {localization.settings.changeAvatar}
          </DropdownMenuTrigger>

          <DropdownMenuContent className="min-w-fit">
            <DropdownMenuItem onClick={() => fileInputRef.current?.click()}>
              <Upload className="text-muted-foreground" />

              {localization.settings.uploadAvatar}
            </DropdownMenuItem>

            <DropdownMenuItem
              variant="destructive"
              disabled={!session?.user.image}
              onClick={handleDelete}
            >
              <Trash2 />

              {localization.settings.deleteAvatar}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </Field>
  )
}
