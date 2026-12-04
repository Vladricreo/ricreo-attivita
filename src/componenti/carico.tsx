"use client"

import { Gauge } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { SOGLIE_CARICO, caricoDi, conQuesta, giorniLavorativiIntorno, giornoPiuLeggero, livelloCarico, nomeGiorno, nomeGiornoBreve, type LivelloCarico, type MappaCarico } from "../carico"
import { COLORI_CARICO } from "../colori"
import { useAttivita } from "../contesto"
import { GIORNI_BREVI, assenzaDi, durata, giornoSettimana, oggiIso, plurale, primoNome } from "../regole"
import { Bottone } from "../ui/bottone"
import { cn } from "../ui/cn"
import { Suggerimento } from "../ui/suggerimento"
import { useAssenze } from "./assenze"

/**
 * Carico di lavoro delle persone nella finestra [dal, al] (da tasks.carico, `escludi` toglie un'attività dal conto).
 * Aspetta 300 ms dopo l'ultimo cambio di argomenti, scarta le risposte superate e si aggiorna quando cambiano
 * le attività in tempo reale. Null finché non arriva (e se la funzione non esiste ancora: nessun errore a schermo).
 */
export function useCarico(persone: string[], dal: string | null, al: string | null, escludi?: string | null): MappaCarico | null {
  const { api, tasks } = useAttivita()
  const chiave = `${[...persone].sort().join(",")}|${dal}|${al}|${escludi ?? ""}`
  const [risultato, setRisultato] = useState<{ chiave: string; mappa: MappaCarico } | null>(null)
  const ultima = useRef(0)
  const valido = persone.length > 0 && !!dal && !!al
  useEffect(() => {
    if (!valido) return
    const numero = ++ultima.current
    const timer = setTimeout(async () => {
      const mappa = await api.carico(persone, dal!, al!, escludi)
      // Risposta superata da una richiesta più recente: si butta.
      if (numero === ultima.current && mappa) setRisultato({ chiave, mappa })
    }, 300)
    return () => clearTimeout(timer)
    // `persone` entra tramite `chiave` (l'array cambia identità a ogni render); `tasks` richiama dopo le modifiche in tempo reale.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, chiave, valido, tasks])
  // Con argomenti cambiati il vecchio risultato non vale più: niente finché non arriva il nuovo.
  return valido && risultato?.chiave === chiave ? risultato.mappa : null
}

const RANGO: Record<LivelloCarico, number> = { libera: 0, impegnata: 1, piena: 2 }

/**
 * Avviso quando si assegna un'attività: nomina chi, con questa, sarebbe "impegnato" o "pieno" il giorno della
 * scadenza, mostra i giorni intorno (striscia) e propone il giorno più leggero. Niente mentre carica o se tutto è libero.
 */
export function AvvisoCarico({
  persone,
  giorno,
  escludi,
  questa,
  onSposta,
  minimo,
}: {
  persone: string[]
  giorno: string | null | undefined
  escludi?: string | null
  questa: { minuti: number | null; routine: boolean }
  onSposta?: (giorno: string) => void
  /** Il suggerimento non va prima di questo giorno (la data di inizio dell'attività). */
  minimo?: string | null
}) {
  const { me } = useAttivita()
  const assenze = useAssenze()
  const giorni = giorno ? giorniLavorativiIntorno(giorno, 2, 2) : []
  const m = useCarico(persone, giorni[0] ?? null, giorni[giorni.length - 1] ?? null, escludi)
  // Niente finché mancano carico o assenze, e niente per scadenze già passate.
  if (!giorno || !m || !assenze || giorno < oggiIso()) return null

  // Chi sarebbe oltre il limite quel giorno (gli assenti li copre AvvisoAssenze; per me solo se piena).
  const nominati = persone.flatMap((id) => {
    if (assenzaDi(assenze, id, giorno)) return []
    const livello = livelloCarico(conQuesta(caricoDi(m, id, giorno), questa))
    if (livello === "libera" || (id === me && livello !== "piena")) return []
    return [{ id, livello }]
  })
  if (!nominati.length) return null

  const visibili = nominati.slice(0, 3)
  const altri = nominati.length - visibili.length
  const piuAlto = nominati.reduce((a, n) => (RANGO[n.livello] > RANGO[a.livello] ? n : a))
  const leggero = giornoPiuLeggero(m, persone, giorno, assenze, questa, undefined, minimo)

  return (
    <div className={cn("flex flex-col gap-1.5 rounded-md border px-2.5 py-1.5 text-xs", COLORI_CARICO[piuAlto.livello].avviso)}>
      <div className="flex items-start gap-2">
        <Gauge className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <div className="min-w-0 flex-1 space-y-1.5">
          {visibili.map(({ id, livello }) => {
            const n = caricoDi(m, id, giorno).in_scadenza
            const scadute = m[id]?.scadute ?? 0
            return (
              <div key={id} className="space-y-1">
                <div>
                  <FraseCarico id={id} n={n} giorno={giorno} livello={livello} minuti={conQuesta(caricoDi(m, id, giorno), questa).minuti} />
                  {scadute > 0 ? ` · ${plurale(scadute, "scaduta", "scadute")}` : ""}
                </div>
                <Striscia m={m} id={id} giorni={giorni} giorno={giorno} questa={questa} />
              </div>
            )
          })}
          {altri > 0 ? <div>{altri === 1 ? "e un'altra persona" : `e altre ${altri} persone`}</div> : null}
        </div>
      </div>
      {leggero ? (
        <div className="flex flex-wrap items-center gap-2">
          <span>{nomeGiorno(leggero, true)} è più leggero</span>
          {onSposta ? (
            <Bottone variante="contorno" misura="sm" onClick={() => onSposta(leggero)}>
              Sposta a {nomeGiorno(leggero)}
            </Bottone>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * "Hai già 4 attività giovedì 10: con questa sarebbe piena" / "Anna ha già…": la frase dell'avviso, riusata dal tooltip del segno compatto.
 * `minuti` sono i minuti stimati del giorno con questa attività: se arrivano alla soglia "impegnata" si aggiungono le ore ("· 6 h stimate").
 */
function FraseCarico({ id, n, giorno, livello, minuti = 0 }: { id: string; n: number; giorno: string; livello: LivelloCarico; minuti?: number }) {
  const { persona, me } = useAttivita()
  return (
    <>
      {id === me ? "Hai" : <><span className="font-medium">{primoNome(persona(id)?.nome)}</span> ha</>} già {n} attività {nomeGiorno(giorno)}: con questa sarebbe {livello}
      {minuti >= SOGLIE_CARICO.impegnata.minuti ? ` · ${durata(minuti)} stimate` : ""}
    </>
  )
}

/**
 * Segno compatto per i posti stretti (righe, chip): compare solo se almeno una delle persone, con questa attività,
 * sarebbe "piena" il giorno indicato. Testo "Anna: gio 10 piena" (più persone: "Anna e altri 2: …"), spiegazione nel tooltip.
 * Niente se manca il carico (mappa null) o le assenze, se il giorno manca o è passato; gli assenti quel giorno non contano.
 */
export function SegnoCarico({
  mappa,
  persone,
  giorno,
  questa = { minuti: null, routine: false },
}: {
  mappa: MappaCarico | null
  persone: string[]
  giorno: string | null | undefined
  questa?: { minuti: number | null; routine: boolean }
}) {
  const { persona, me } = useAttivita()
  const assenze = useAssenze()
  // Niente finché mancano carico o assenze, e niente per scadenze già passate.
  if (!mappa || !assenze || !giorno || giorno < oggiIso()) return null
  // Chi è assente quel giorno non conta tra le persone "piene" (come in AvvisoCarico).
  const piene = persone.filter((id) => !assenzaDi(assenze, id, giorno) && livelloCarico(conQuesta(caricoDi(mappa, id, giorno), questa)) === "piena")
  if (!piene.length) return null
  const nome = piene[0] === me ? "Tu" : primoNome(persona(piene[0])?.nome)
  const testo = piene.length === 1 ? nome : `${nome} e altri ${piene.length - 1}`
  return (
    <Suggerimento
      testo={
        <div className="space-y-1">
          {piene.map((id) => (
            <div key={id}>
              <FraseCarico id={id} n={caricoDi(mappa, id, giorno).in_scadenza} giorno={giorno} livello="piena" minuti={conQuesta(caricoDi(mappa, id, giorno), questa).minuti} />
            </div>
          ))}
        </div>
      }
    >
      <span className={cn("inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[11px] leading-none", COLORI_CARICO.piena.avviso)}>
        <Gauge className="h-3 w-3" />
        {testo}: {nomeGiornoBreve(giorno)} piena
      </span>
    </Suggerimento>
  )
}

/** Striscia compatta di UNA persona sotto la sua riga, con i giorni intorno alla scadenza: nome breve, numero di attività, colore del livello; assenza = motivo o "via". */
function Striscia({ m, id, giorni, giorno, questa }: { m: MappaCarico; id: string; giorni: string[]; giorno: string; questa: { minuti: number | null; routine: boolean } }) {
  const assenze = useAssenze()
  return (
    <div className="flex gap-1">
      {giorni.map((g) => {
        const scadenza = g === giorno
        const assenza = assenzaDi(assenze, id, g)
        const c = scadenza ? conQuesta(caricoDi(m, id, g), questa) : caricoDi(m, id, g)
        const colori = COLORI_CARICO[livelloCarico(c)]
        return (
          <div
            key={g}
            className={cn(
              "flex min-w-0 flex-1 items-center justify-center gap-1 rounded border px-1 py-px leading-tight",
              assenza ? "border-border bg-muted text-muted-foreground" : colori.cella,
              scadenza && "ring-2 ring-foreground/40",
            )}
          >
            <span className="text-[10px] text-muted-foreground">{GIORNI_BREVI[giornoSettimana(g)]}</span>
            {assenza ? (
              <span className="max-w-full truncate text-[10px]">{assenza.motivo?.toLowerCase() || "via"}</span>
            ) : (
              <span className={cn("text-xs font-semibold", colori.numero)}>{c.in_scadenza}</span>
            )}
          </div>
        )
      })}
    </div>
  )
}
