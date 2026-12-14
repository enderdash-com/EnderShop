import { fileToAvatarDataUrl } from "@better-auth-ui/core"
import { useAuth, useSession, useUpdateUser } from "@better-auth-ui/react"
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
import { Trash2, Upload } from "lucide-react"
import { useRef, useState } from "react"
import type { ChangeEvent } from "react"
import { toast } from "sonner"

import { UserAvatar } from "@/components/auth/user/user-avatar"
import {
  ClientOperationError,
  runClientEffect,
  tryClientPromise,
} from "@/lib/client-runtime"

export type ChangeAvatarProps = {
  className?: string
}

export function ChangeAvatar({ className }: ChangeAvatarProps) {
  const { authClient, localization, avatar } = useAuth()
  const { data: session } = useSession(authClient)

  const { mutate: updateUser, isPending: updatePending } =
    useUpdateUser(authClient)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const [isUploading, setIsUploading] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)

  const isPending = updatePending || isUploading || isDeleting

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return

    e.target.value = ""

    setIsUploading(true)

    void runClientEffect(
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
            updateUser(
              { image },
              {
                onSuccess: () =>
                  toast.success(localization.settings.avatarChangedSuccess),
              }
            )
          },
          catch: (cause) =>
            ClientOperationError.make({ operation: "Avatar update", cause }),
        })
      }).pipe(
        Effect.catch((error) =>
          Console.error(
            "[Better Auth UI] Image operation failed",
            error.cause
          ).pipe(
            Effect.andThen(
              Effect.sync(() => {
                toast.error(localization.errors.imageUploadFailed)
              })
            )
          )
        ),
        Effect.andThen(
          Effect.sync(() => {
            setIsUploading(false)
          })
        )
      )
    )
  }

  function handleDelete() {
    const currentImage = session?.user.image

    updateUser(
      { image: null },
      {
        onSuccess: () =>
          runClientEffect(
            Effect.gen(function* () {
              if (currentImage) {
                setIsDeleting(true)
                yield* tryClientPromise("Avatar deletion", () =>
                  Promise.resolve(avatar.delete?.(currentImage))
                ).pipe(
                  Effect.ensuring(
                    Effect.sync(() => {
                      setIsDeleting(false)
                    })
                  )
                )
              }

              toast.success(localization.settings.avatarDeletedSuccess)
            })
          ),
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
