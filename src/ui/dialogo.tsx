"use client"

import * as D from "@radix-ui/react-dialog"
import { X } from "lucide-react"
import type { ReactNode } from "react"
import { cn } from "./cn"

/** Finestra centrata (su mobile occupa quasi tutto lo schermo). */
export function Dialogo({
  aperto,
  onChiudi,
  titolo,
  descrizione,
  children,
  piede,
  className,
  bloccante,
}: {
  aperto: boolean
  onChiudi: () => void
  titolo: ReactNode
  descrizione?: ReactNode
  children: ReactNode
  piede?: ReactNode
  className?: string
  /** Si chiude solo dai bottoni del piede (niente X, Esc o clic fuori). */
  bloccante?: boolean
}) {
  const ferma = bloccante ? (e: Event) => e.preventDefault() : undefined
  return (
    <D.Root open={aperto} onOpenChange={(v) => !v && !bloccante && onChiudi()}>
      <D.Portal>
        <D.Overlay className={cn("fixed inset-0 bg-black/50", bloccante ? "z-[60]" : "z-50")} />
        <D.Content
          className={cn(
            // Su mobile sale dal basso a tutta larghezza; da sm in su è centrata.
            "fixed inset-x-0 bottom-0 mx-auto flex max-h-[92dvh] w-full max-w-lg flex-col rounded-t-2xl border border-b-0 border-border bg-background shadow-xl focus:outline-hidden sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:w-[calc(100vw-1.5rem)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl sm:border-b",
            bloccante ? "z-[60]" : "z-50",
            className,
          )}
          onEscapeKeyDown={ferma}
          onPointerDownOutside={ferma}
          onInteractOutside={ferma}
        >
          <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-muted-foreground/25 sm:hidden" aria-hidden />
          <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3 sm:px-5 sm:py-4">
            <div className="min-w-0">
              <D.Title className="text-base font-semibold leading-tight">{titolo}</D.Title>
              {descrizione ? (
                <D.Description className="mt-1 text-sm text-muted-foreground">{descrizione}</D.Description>
              ) : (
                <D.Description className="sr-only">{typeof titolo === "string" ? titolo : "Finestra"}</D.Description>
              )}
            </div>
            {bloccante ? null : (
              <D.Close className="-m-1.5 rounded-md p-2 text-muted-foreground hover:bg-accent hover:text-foreground" aria-label="Chiudi">
                <X className="h-4 w-4" />
              </D.Close>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-4 sm:px-5">{children}</div>
          {piede ? (
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:px-5 sm:pb-3">{piede}</div>
          ) : null}
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}

/** Pannello laterale a destra (dettaglio attività); su mobile a schermo intero. */
export function Pannello({
  aperto,
  onChiudi,
  titolo,
  children,
  className,
}: {
  aperto: boolean
  onChiudi: () => void
  titolo: string
  children: ReactNode
  className?: string
}) {
  return (
    <D.Root open={aperto} onOpenChange={(v) => !v && onChiudi()}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <D.Content
          className={cn(
            "fixed inset-y-0 right-0 z-50 flex h-[100dvh] w-full flex-col border-l border-border bg-background shadow-2xl focus:outline-hidden sm:w-[min(calc(100vw-3rem),76rem)]",
            className,
          )}
          onOpenAutoFocus={(e) => e.preventDefault()}
          // Esc dentro un campo che lo usa per annullare (attributo data-esc-annulla) non chiude il pannello.
          onEscapeKeyDown={(e) => {
            if ((document.activeElement as HTMLElement | null)?.closest("[data-esc-annulla]")) e.preventDefault()
          }}
        >
          <D.Title className="sr-only">{titolo}</D.Title>
          <D.Description className="sr-only">Dettaglio dell&apos;attività</D.Description>
          {children}
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}

export const ChiudiPannello = D.Close
