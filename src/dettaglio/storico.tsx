"use client"

import { Check, ChevronDown, History, LoaderCircle, Minus, Pause, Repeat } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { AvatarPersona } from "../componenti/persone"
import { useAttivita } from "../contesto"
import { messaggioErrore } from "../dati/api"
import { aggiungiGiorniIso, dataBreve, GIORNI_BREVI, giornoRoma, giornoSettimana, oggiIso, oraRoma, PRIORITA, primoNome } from "../regole"
import type { Completamento, GiroNonChiuso, Priorita, Task, VoceGiro, VoceStorico } from "../tipi"
import { cn } from "../ui/cn"

/** Giro di una ricorrente (o chiusura con checklist) da mostrare come scheda, con le sue voci. */
type Giro = { chiuso: boolean; prossima: string | null; voci: VoceGiro[] }

/** Un passaggio della cronologia: una voce di storico, o un completamento importato senza storico. */
type Evento = {
  chiave: string
  quando: string
  attore: string | null
  testo: string
  /** Il testo è già una frase intera, senza chi l'ha fatto davanti (es. giro rimasto aperto). */
  frase?: boolean
  giro?: Giro
}

/** "mar 1 dic" */
const giornoTesto = (iso: string) => `${GIORNI_BREVI[giornoSettimana(iso)]} ${dataBreve(iso)}`

/** Intestazione di un giorno della cronologia: Oggi, Ieri o "mar 1 dic". */
function etichettaGiorno(iso: string): string {
  const oggi = oggiIso()
  if (iso === oggi) return "Oggi"
  if (iso === aggiungiGiorniIso(oggi, -1)) return "Ieri"
  return giornoTesto(iso)
}

/**
 * Chi ha fatto cosa sull'attività (e sulle sue sottotask), giorno per giorno. I giri delle ricorrenti (chiusi o
 * rimasti aperti) diventano schede con le voci della checklist: in sospeso con motivo e prossimo passo sempre in
 * vista, le altre (con l'ora in cui sono state fatte) a richiesta.
 */
export function Storico({ t }: { t: Task }) {
  const { api, tasks, persona, stato, categoria, sottocategoria, config, base } = useAttivita()
  const [voci, setVoci] = useState<VoceStorico[] | null>(null)
  const [completamenti, setCompletamenti] = useState<Completamento[]>([])
  const [giriAperti, setGiriAperti] = useState<GiroNonChiuso[]>([])
  const [errore, setErrore] = useState<string | null>(null)
  const ids = [t.id, ...(tasks ?? []).filter((s) => s.padre_id === t.id).map((s) => s.id)]
  const chiave = ids.join(",")

  useEffect(() => {
    let vivo = true
    Promise.all([api.storico(chiave.split(",")), api.completamentiDi(t.id), api.giriNonChiusiDi(t.id).catch(() => [])])
      .then(([s, c, g]) => {
        if (!vivo) return
        setVoci(s)
        setCompletamenti(c)
        setGiriAperti(g)
      })
      .catch((e) => vivo && setErrore(messaggioErrore(e)))
    return () => {
      vivo = false
    }
  }, [api, chiave, t.id, t.aggiornato_at])

  const gruppi = useMemo(() => {
    if (!voci) return []
    const nome = (id: unknown) => (typeof id === "string" ? (persona(id)?.nome ?? "una persona") : "una persona")
    const data = (d: unknown) => (typeof d === "string" ? dataBreve(d) : "nessuna")
    const nomeApp = (slug: unknown) => base?.app.find((a) => a.slug === slug)?.nome ?? (typeof slug === "string" ? slug : null)
    // Il completamento di un "l'ha fatta" è quello registrato nello stesso momento.
    const completamentoDi = (quando: string) => completamenti.find((c) => Math.abs(Date.parse(c.completata_at) - Date.parse(quando)) < 5000)

    const testo = (v: VoceStorico): string => {
      const d = v.dettagli as Record<string, unknown>
      const suSotto = v.task_id !== t.id ? ` (sottotask “${(tasks ?? []).find((s) => s.id === v.task_id)?.titolo ?? ""}”)` : ""
      switch (v.azione) {
        case "creata":
          return `ha creato l'attività${d.app && d.app !== config.app ? ` da ${nomeApp(d.app)}` : ""}${suSotto}`
        case "sottotask":
          return `ha aggiunto la sottotask “${d.titolo}”`
        case "campo":
          if (d.campo === "titolo") return `ha cambiato il titolo in “${d.dopo}”${suSotto}`
          if (d.campo === "descrizione") return `ha modificato la descrizione${suSotto}`
          if (d.campo === "priorita") return `ha messo priorità ${PRIORITA[d.dopo as Priorita]?.label.toLowerCase() ?? d.dopo}${suSotto}`
          return `ha modificato ${d.campo}${suSotto}`
        case "stato":
          return `ha spostato da ${stato(d.prima as string)?.nome ?? d.prima} a ${stato(d.dopo as string)?.nome ?? d.dopo}${suSotto}`
        case "date":
          if (d.prima !== d.dopo) return `ha cambiato la scadenza da ${data(d.prima)} a ${data(d.dopo)}${suSotto}`
          return `ha cambiato l'inizio da ${data(d.inizio_prima)} a ${data(d.inizio_dopo)}${suSotto}`
        case "categoria": {
          const c = categoria(d.dopo as string)?.nome ?? d.dopo
          const s = d.sotto_dopo ? sottocategoria(d.sotto_dopo as string)?.nome : null
          return `ha spostato in ${c}${s ? ` · ${s}` : ""}${suSotto}`
        }
        case "assegnata":
          return d.persona === v.attore ? `si è presa l'attività${suSotto}` : `l'ha assegnata a ${nome(d.persona)}${suSotto}`
        case "tolta":
          return d.persona === v.attore ? `si è tolta dall'attività${suSotto}` : `ha tolto ${nome(d.persona)}${suSotto}`
        case "parte_fatta":
          return `ha fatto la sua parte${suSotto}`
        case "completata":
          return d.prossima && typeof d.scadenza === "string" ? `ha chiuso il giro di ${giornoTesto(d.scadenza)}` : `l'ha completata${suSotto}`
        case "riaperta":
          return `l'ha riaperta${suSotto}`
        case "archiviata":
          return `l'ha archiviata${d.motivo ? `: ${d.motivo}` : ""}`
        case "attesa":
          return `l'ha messa in attesa: ${d.motivo}${d.ricontrolla ? ` (ricontrollo il ${data(d.ricontrolla)})` : ""}${suSotto}`
        case "checkin":
          return `ha fatto check-in: ci sta lavorando${suSotto}`
        case "checkout":
          return `ha fatto check-out${suSotto}`
        case "ripresa":
          return `ha tolto l'attesa: si riparte${suSotto}`
        case "ripristinata":
          return "l'ha riportata tra le attività"
        case "eliminata":
          return `l'ha spostata nel cestino${suSotto}`
        case "recuperata":
          return `l'ha recuperata dal cestino${suSotto}`
        case "personale":
          return "l'ha resa personale"
        case "condivisa":
          return "l'ha resa visibile a chi è coinvolto"
        case "sollecito":
          return `ha mandato ${d.forte ? "un sollecito forte" : "un promemoria"} a ${nome(d.persona)}`
        case "allegato":
          return `ha aggiunto ${d.nome ?? "un file"}${suSotto}`
        case "giro_non_chiuso":
          return typeof d.scadenza === "string" ? `Il giro di ${giornoTesto(d.scadenza)} è rimasto aperto` : "Un giro è rimasto aperto"
        default:
          return v.azione
      }
    }

    const eventi: Evento[] = []
    const usati = new Set<string>()
    // La creazione di una sottotask è già la voce "ha aggiunto la sottotask" sulla principale.
    for (const v of voci.filter((x) => !(x.azione === "creata" && x.task_id !== t.id))) {
      const d = v.dettagli as Record<string, unknown>
      let giro: Giro | undefined
      if (v.azione === "completata" && v.task_id === t.id) {
        const c = completamentoDi(v.creato_at)
        if (c) usati.add(c.id)
        giro = { chiuso: true, prossima: typeof d.prossima === "string" ? d.prossima : null, voci: c?.voci ?? [] }
      } else if (v.azione === "giro_non_chiuso") {
        const g = giriAperti.find((x) => x.scadenza === d.scadenza)
        giro = { chiuso: false, prossima: typeof d.prossima === "string" ? d.prossima : null, voci: g?.voci ?? [] }
      }
      eventi.push({ chiave: `s${v.id}`, quando: v.creato_at, attore: v.attore, testo: testo(v), frase: v.azione === "giro_non_chiuso", giro })
    }
    // Completamenti importati (senza voce di storico): al loro posto nella cronologia.
    for (const c of completamenti) {
      if (usati.has(c.id) || eventi.some((e) => e.giro?.chiuso && Math.abs(Date.parse(e.quando) - Date.parse(c.completata_at)) < 5000)) continue
      eventi.push({
        chiave: `c${c.id}`,
        quando: c.completata_at,
        attore: c.completata_da,
        testo: c.scadenza ? `ha chiuso il giro di ${giornoTesto(c.scadenza)}` : "l'ha completata",
        giro: { chiuso: true, prossima: null, voci: c.voci ?? [] },
      })
    }

    eventi.sort((a, b) => Date.parse(b.quando) - Date.parse(a.quando))
    const perGiorno = new Map<string, Evento[]>()
    for (const e of eventi) {
      const g = giornoRoma(e.quando)
      perGiorno.set(g, [...(perGiorno.get(g) ?? []), e])
    }
    return [...perGiorno.entries()]
  }, [voci, completamenti, giriAperti, persona, stato, categoria, sottocategoria, config.app, base?.app, tasks, t.id])

  if (errore) return <p className="p-4 text-sm text-destructive">{errore}</p>
  if (!voci)
    return (
      <div className="flex justify-center py-10">
        <LoaderCircle className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    )
  if (!gruppi.length)
    return (
      <div className="flex flex-col items-center gap-2 py-10 text-sm text-muted-foreground">
        <History className="h-6 w-6 opacity-40" /> Nessuna modifica registrata.
      </div>
    )

  return (
    <div className="space-y-5 p-4">
      {gruppi.map(([giorno, eventi]) => (
        <section key={giorno}>
          <h4 className="mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{etichettaGiorno(giorno)}</h4>
          <ol className="relative space-y-4 before:absolute before:bottom-3 before:left-3 before:top-3 before:w-px before:bg-border">
            {eventi.map((e) => (
              <li key={e.chiave} className="relative flex gap-3">
                <span className="relative z-[1] shrink-0 rounded-full bg-background ring-4 ring-background">
                  {e.attore ? (
                    <AvatarPersona id={e.attore} misura="sm" />
                  ) : (
                    <span className="flex h-6 w-6 items-center justify-center rounded-full bg-muted text-muted-foreground">
                      <Repeat className="h-3.5 w-3.5" />
                    </span>
                  )}
                </span>
                <div className="min-w-0 flex-1 pt-0.5">
                  <div className="flex items-baseline gap-2">
                    <p className="min-w-0 flex-1 text-sm leading-snug">
                      {e.frase ? (
                        <span className="font-medium">{e.testo}</span>
                      ) : (
                        <>
                          <span className="font-medium">{e.attore ? primoNome(persona(e.attore)?.nome) : "Sistema"}</span>{" "}
                          <span className="text-muted-foreground">{e.testo}</span>
                        </>
                      )}
                    </p>
                    <time dateTime={e.quando} className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                      {oraRoma(e.quando)}
                    </time>
                  </div>
                  {e.giro && (e.giro.voci.length || e.giro.prossima) ? <SchedaGiro giro={e.giro} /> : null}
                </div>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  )
}

/**
 * Scheda di un giro: quante voci fatte, N/A, in sospeso (o non segnate, se è rimasto aperto); le voci in sospeso
 * con motivo e prossimo passo sempre in vista; tutte le voci con l'ora a richiesta; il giro dopo in fondo.
 */
function SchedaGiro({ giro }: { giro: Giro }) {
  const [tutte, setTutte] = useState(false)
  const voci = [...giro.voci].sort((a, b) => a.ordine - b.ordine)
  const fatte = voci.filter((v) => v.fatta_at).length
  const na = voci.filter((v) => !v.fatta_at && v.esito === "na").length
  const sospese = voci.filter((v) => !v.fatta_at && v.esito === "sospesa")
  const vuote = voci.length - fatte - na - sospese.length

  return (
    <div className={cn("mt-2 overflow-hidden rounded-xl border", giro.chiuso ? "border-border bg-muted/30" : "border-amber-500/35 bg-amber-500/5")}>
      {voci.length ? (
        <div className="flex flex-wrap gap-1.5 px-3 pt-2.5">
          <Conteggio n={fatte} testo={fatte === 1 ? "fatta" : "fatte"} classe="bg-emerald-500/15 text-emerald-800 dark:text-emerald-300" />
          <Conteggio n={na} testo="N/A" classe="bg-muted text-muted-foreground" />
          <Conteggio n={sospese.length} testo="in sospeso" classe="bg-amber-500/15 text-amber-800 dark:text-amber-300" />
          <Conteggio n={vuote} testo={vuote === 1 ? "non segnata" : "non segnate"} classe="border border-dashed border-muted-foreground/40 text-muted-foreground" />
        </div>
      ) : null}
      {sospese.length ? (
        <div className="space-y-2 px-3 pt-2.5">
          {sospese.map((v) => (
            <div key={v.id} className="rounded-lg border border-amber-500/30 bg-background p-2.5">
              <div className="flex gap-2 text-sm leading-snug">
                <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-amber-500/20 text-amber-700 dark:text-amber-300">
                  <Pause className="h-2.5 w-2.5" />
                </span>
                <span className="min-w-0 flex-1 font-medium">{v.testo}</span>
              </div>
              <dl className="mt-2 space-y-1.5 pl-6 text-xs leading-snug">
                <div>
                  <dt className="font-semibold text-amber-800 dark:text-amber-300">Motivo</dt>
                  <dd className="whitespace-pre-wrap break-words">{v.motivo}</dd>
                </div>
                <div>
                  <dt className="font-semibold text-amber-800 dark:text-amber-300">Prossimo passo</dt>
                  <dd className="whitespace-pre-wrap break-words">{v.prossimo_passo}</dd>
                </div>
              </dl>
            </div>
          ))}
        </div>
      ) : null}
      {voci.length ? (
        <>
          <button
            type="button"
            onClick={() => setTutte((x) => !x)}
            aria-expanded={tutte}
            className="flex min-h-9 w-full items-center gap-1.5 px-3 text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", tutte && "rotate-180")} />
            {tutte ? "Nascondi le voci" : `Tutte le voci (${voci.length})`}
          </button>
          {tutte ? (
            <ul className="space-y-2 border-t border-border px-3 py-2.5">
              {voci.map((v) => (
                <RigaVoce key={v.id} v={v} />
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
      {giro.prossima ? (
        <div className={cn("px-3 py-2 text-xs text-muted-foreground", voci.length && "border-t border-border")}>
          {giro.chiuso ? "Giro dopo" : "Riparte da capo"}: <span className="font-medium text-foreground">{giornoTesto(giro.prossima)}</span>
        </div>
      ) : null}
    </div>
  )
}

function Conteggio({ n, testo, classe }: { n: number; testo: string; classe: string }) {
  if (!n) return null
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium", classe)}>
      <span className="tabular-nums">{n}</span> {testo}
    </span>
  )
}

/** Una voce nella lista completa del giro: com'è finita e, se fatta, a che ora. */
function RigaVoce({ v }: { v: VoceGiro }) {
  const fatta = !!v.fatta_at
  const na = !fatta && v.esito === "na"
  const sospesa = !fatta && v.esito === "sospesa"
  return (
    <li className="flex gap-2 text-xs leading-snug">
      <span
        className={cn(
          "mt-px flex h-4 w-4 shrink-0 items-center justify-center rounded-full",
          fatta
            ? "bg-emerald-500 text-white"
            : na
              ? "bg-muted text-muted-foreground"
              : sospesa
                ? "bg-amber-500/20 text-amber-700 dark:text-amber-300"
                : "border border-dashed border-muted-foreground/50",
        )}
      >
        {fatta ? <Check className="h-2.5 w-2.5" strokeWidth={3} /> : na ? <Minus className="h-2.5 w-2.5" /> : sospesa ? <Pause className="h-2 w-2" /> : null}
      </span>
      <span className={cn("min-w-0 flex-1 break-words", !fatta && !sospesa && "text-muted-foreground")}>{v.testo}</span>
      <span className="shrink-0 tabular-nums text-muted-foreground">{fatta ? oraRoma(v.fatta_at!) : na ? "N/A" : sospesa ? "sospesa" : "—"}</span>
    </li>
  )
}
