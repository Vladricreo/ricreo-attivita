"use client"

import { Pause, Play } from "lucide-react"
import { useEffect, useState } from "react"
import { useAttivita } from "../contesto"
import { aperta, inCheckin, mioCheckin, primoNome } from "../regole"
import type { Task } from "../tipi"
import { Bottone } from "../ui/bottone"
import { cn } from "../ui/cn"
import { Suggerimento } from "../ui/suggerimento"
import { GruppoAvatar } from "./persone"

/**
 * Check-in: "ci sto lavorando adesso". Una persona è in check-in su una sola attività alla volta;
 * finisce quando la completa (o fa la sua parte), la mette in attesa o fa check-out.
 * Le attività in check-in pulsano in lista, bacheca e dettaglio.
 */

/** "da 5 min", "da 2 ore", "da 3 giorni": da quanto è in check-in. */
export function daQuanto(dal: string): string {
  const min = Math.max(0, Math.round((Date.now() - Date.parse(dal)) / 60_000))
  if (min < 1) return "da adesso"
  if (min < 60) return `da ${min} min`
  const ore = Math.floor(min / 60)
  if (ore < 24) return `da ${ore} ${ore === 1 ? "ora" : "ore"}`
  const giorni = Math.floor(ore / 24)
  return `da ${giorni} ${giorni === 1 ? "giorno" : "giorni"}`
}

/** Ridisegna ogni minuto (per "da 5 min"). */
function useOgniMinuto() {
  const [, setN] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setN((n) => n + 1), 60_000)
    return () => clearInterval(id)
  }, [])
}

/** Pallino che pulsa: qualcuno ci sta lavorando adesso. */
export function PuntoVivo({ className }: { className?: string }) {
  return (
    <span className={cn("relative flex h-2 w-2 shrink-0", className)} aria-hidden>
      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-sky-400 opacity-75" />
      <span className="relative inline-flex h-2 w-2 rounded-full bg-sky-500" />
    </span>
  )
}

/**
 * Sfondo che pulsa dietro una riga o una scheda in check-in (il contenitore deve essere `relative`).
 * Con `barra` aggiunge la striscia a sinistra (righe della lista).
 */
export function PulsazioneCheckin({ t, barra }: { t: Task; barra?: boolean }) {
  if (!inCheckin(t)) return null
  return (
    <>
      <span aria-hidden className="pointer-events-none absolute inset-0 animate-pulse bg-sky-500/10 dark:bg-sky-400/10" />
      {barra ? <span aria-hidden className="pointer-events-none absolute inset-y-0 left-0 w-1 animate-pulse bg-sky-500" /> : null}
    </>
  )
}

/** Testo di chi ci sta lavorando: "Ci stai lavorando", "Marco ci sta lavorando", "Tu e Marco ci state lavorando". */
function testoChi(ids: string[], me: string | null, nome: (id: string) => string): string {
  const io = !!me && ids.includes(me)
  const altri = ids.filter((id) => id !== me).map(nome)
  if (io && !altri.length) return "Ci stai lavorando"
  if (io) return `Tu e ${altri.join(", ")} ci state lavorando`
  if (altri.length === 1) return `${altri[0]} ci sta lavorando`
  return `${altri.slice(0, -1).join(", ")} e ${altri.at(-1)} ci stanno lavorando`
}

/** Etichetta "in corso": pallino che pulsa, chi ci lavora e da quanto. Con `breve` solo pallino e avatar. */
export function BadgeCheckin({ t, breve, className }: { t: Task; breve?: boolean; className?: string }) {
  const { me, persona } = useAttivita()
  useOgniMinuto()
  if (!inCheckin(t)) return null
  const ids = t.checkin.map((c) => c.user_id)
  const chi = testoChi(ids, me, (id) => primoNome(persona(id)?.nome))
  const primo = t.checkin.reduce((a, c) => (c.dal < a ? c.dal : a), t.checkin[0].dal)
  const testo = `${chi} · ${daQuanto(primo)}`
  return (
    <Suggerimento testo={testo}>
      <span
        className={cn(
          "inline-flex min-w-0 shrink-0 items-center gap-1.5 rounded-full bg-sky-500/10 py-0.5 pl-1.5 pr-1 text-[11px] font-medium text-sky-700 dark:text-sky-300",
          className,
        )}
      >
        <PuntoVivo />
        {breve ? null : <span className="truncate">{mioCheckin(t, me) ? "In corso" : "Ci lavorano"}</span>}
        <GruppoAvatar ids={ids} max={3} misura="xs" />
      </span>
    </Suggerimento>
  )
}

/**
 * Bottone di check-in / check-out della persona collegata.
 * "icona" per righe e schede (piccolo), "pieno" per il dettaglio.
 */
export function BottoneCheckin({ t, variante = "icona", className }: { t: Task; variante?: "icona" | "pieno"; className?: string }) {
  const { me, azioni } = useAttivita()
  const [invio, setInvio] = useState(false)
  if (!me || !aperta(t)) return null
  const mio = mioCheckin(t, me)
  const fai = async () => {
    if (invio) return
    setInvio(true)
    await azioni.checkin(t, !mio)
    setInvio(false)
  }
  const aiuto = mio
    ? "Check-out: smetti di lavorarci (resta da completare)"
    : "Check-in: segna che ci stai lavorando adesso. Pulsa finché non la completi"
  if (variante === "pieno")
    return (
      <Suggerimento testo={aiuto}>
        <Bottone
          variante="contorno"
          misura="sm"
          disabled={invio}
          onClick={() => void fai()}
          className={cn(mio ? "text-muted-foreground" : "border-sky-500/50 text-sky-700 hover:bg-sky-500/10 dark:text-sky-300", className)}
        >
          {mio ? <Pause /> : <Play />} {mio ? "Check-out" : "Check-in"}
        </Bottone>
      </Suggerimento>
    )
  return (
    <Suggerimento testo={aiuto}>
      <button
        type="button"
        aria-label={mio ? "Check-out" : "Check-in"}
        aria-pressed={mio}
        disabled={invio}
        onClick={(e) => {
          e.stopPropagation()
          void fai()
        }}
        onPointerDown={(e) => e.stopPropagation()}
        className={cn(
          "relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-50 after:absolute after:-inset-1.5 after:content-['']",
          mio ? "bg-sky-500 text-white hover:bg-sky-600" : "text-muted-foreground hover:bg-sky-500/10 hover:text-sky-600",
          className,
        )}
      >
        {mio ? <Pause className="h-3 w-3 fill-current" /> : <Play className="h-3.5 w-3.5" />}
      </button>
    </Suggerimento>
  )
}
