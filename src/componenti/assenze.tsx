"use client"

import { CalendarOff } from "lucide-react"
import { useEffect, useState } from "react"
import { useAttivita } from "../contesto"
import { aggiungiGiorniIso, assenzaDi, oggiIso, primoNome, testoAssenza } from "../regole"
import type { Assenza } from "../tipi"

/** Avvisa i componenti montati che le assenze sono cambiate (es. dopo averne segnata una nell'app). */
export const ASSENZE_CAMBIATE = "attivita:assenze-cambiate"

// Un solo caricamento (e un solo canale in tempo reale) per tutta la pagina, condiviso dai componenti.
type Client = ReturnType<typeof useAttivita>["config"]["supabase"]
let cache: Assenza[] | null = null
let clientCache: Client | null = null
let utenti = 0
let staccaCanale: (() => void) | null = null
const ascoltatori = new Set<(a: Assenza[]) => void>()

/** Legge le assenze da ieri in avanti (quelle passate non servono per assegnare) e avvisa chi ascolta. */
async function leggi(sb: Client) {
  const { data, error } = await sb.schema("tasks").from("assenze").select("*").gte("al", aggiungiGiorniIso(oggiIso(), -1)).order("dal")
  // Migration non ancora applicata o rete assente: nessuna assenza, la pagina funziona come prima.
  cache = error ? [] : ((data ?? []) as Assenza[])
  ascoltatori.forEach((f) => f(cache!))
}

/**
 * Assenze di tutte le persone (da ieri in avanti), aggiornate in tempo reale.
 * Null finché non sono caricate.
 */
export function useAssenze(): Assenza[] | null {
  const { config } = useAttivita()
  const sb = config.supabase
  const [assenze, setAssenze] = useState<Assenza[] | null>(clientCache === sb ? cache : null)
  useEffect(() => {
    ascoltatori.add(setAssenze)
    utenti++
    if (clientCache !== sb || !staccaCanale) {
      staccaCanale?.()
      clientCache = sb
      cache = null
      void leggi(sb)
      const canale = sb
        .channel(`attivita-assenze:${Math.random().toString(36).slice(2, 8)}`)
        .on("postgres_changes" as never, { event: "*", schema: "tasks", table: "assenze" }, () => void leggi(sb))
        .subscribe()
      const f = () => void leggi(sb)
      window.addEventListener(ASSENZE_CAMBIATE, f)
      staccaCanale = () => {
        window.removeEventListener(ASSENZE_CAMBIATE, f)
        void sb.removeChannel(canale)
      }
    } else if (cache) setAssenze(cache)
    return () => {
      ascoltatori.delete(setAssenze)
      utenti--
      // Nessuno ascolta più: si chiude il canale (si riapre al prossimo componente).
      if (!utenti) {
        staccaCanale?.()
        staccaCanale = null
      }
    }
  }, [sb])
  return assenze
}

/**
 * Avviso sotto persone e date di un'attività: chi è assente il giorno della scadenza (o oggi, senza
 * scadenza). Per le ricorrenti dice che, se mancano tutti, il giro passa al rientro.
 */
export function AvvisoAssenze({ persone, giorno, ricorrente }: { persone: string[]; giorno: string | null | undefined; ricorrente?: boolean }) {
  const { persona, me } = useAttivita()
  const assenze = useAssenze()
  const oggi = oggiIso()
  const quando = giorno ?? oggi
  const assenti = persone.flatMap((id) => {
    const a = assenzaDi(assenze, id, quando)
    return a ? [{ id, a }] : []
  })
  if (!assenti.length) return null
  const tutti = assenti.length === persone.length
  return (
    <div className="flex items-start gap-2 rounded-md border border-amber-300/60 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
      <CalendarOff className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0">
        {assenti.map(({ id, a }, i) => (
          <span key={id}>
            {i ? " · " : ""}
            <span className="font-medium">{id === me ? "Tu" : primoNome(persona(id)?.nome)}</span> {id === me ? testoAssenza(a, oggi).replace(/^assente/, "sei assente") : testoAssenza(a, oggi)}
          </span>
        ))}
        {giorno ? (tutti ? (ricorrente ? ": il giro passa al primo giorno in cui c'è qualcuno." : ": nessuno la può fare quel giorno.") : ".") : "."}
      </span>
    </div>
  )
}
