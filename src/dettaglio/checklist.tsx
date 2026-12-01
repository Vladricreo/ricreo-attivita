"use client"

import { Check, ChevronDown, ChevronUp, Ellipsis, Lock, Minus, Pause, Pencil, Plus, Trash2, Undo2, X } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { useAttivita } from "../contesto"
import { messaggioErrore } from "../dati/api"
import { checklistBloccata, oraRoma } from "../regole"
import type { Task, VoceChecklist } from "../tipi"
import { avviso } from "../ui/avvisi"
import { Bottone } from "../ui/bottone"
import { AreaTesto, Etichetta, Interruttore } from "../ui/campi"
import { cn } from "../ui/cn"
import { Dialogo } from "../ui/dialogo"
import { Menu, MenuSeparatore, MenuVoce } from "../ui/menu"

type Patch = Partial<Pick<VoceChecklist, "testo" | "fatta_at" | "ordine" | "esito" | "motivo" | "prossimo_passo">>

/** Una voce ha una risposta se è fatta, N/A o in sospeso. */
const risposta = (v: VoceChecklist) => !!v.fatta_at || !!v.esito

/**
 * Checklist dentro l'attività (voci senza persone né date: per quelle ci sono le sottotask).
 * Le voci stanno in un ordine consigliato (riordinabile) e si chiudono come fatte, N/A ("non serve oggi")
 * o in sospeso con motivo e prossimo passo. Ogni voce è una riga grande da toccare (pensata per il telefono).
 * Nelle checklist del turno chi non è manager può solo rispondere: voci e ordine li cambia il manager.
 * `compatta`: solo le risposte (niente aggiunta né opzioni), per la finestra che si apre al completamento.
 */
export function Checklist({ t, compatta, onConteggio }: { t: Task; compatta?: boolean; onConteggio?: (risposte: number, totale: number) => void }) {
  const { api, ricarica, azioni, me, persona } = useAttivita()
  const [voci, setVoci] = useState<VoceChecklist[] | null>(null)
  const [nuova, setNuova] = useState("")
  const [sospesa, setSospesa] = useState<VoceChecklist | null>(null)
  const bloccata = checklistBloccata(t, me, persona(me))
  const struttura = !bloccata && !compatta

  const carica = useCallback(() => {
    api
      .checklist([t.id])
      .then(setVoci)
      .catch((e) => avviso.errore(messaggioErrore(e)))
  }, [api, t.id])

  // Si ricarica anche quando cambiano i conteggi (modifiche di altri in tempo reale).
  useEffect(() => carica(), [carica, t.n_checklist, t.n_checklist_fatte, t.n_checklist_risposte])

  const risposte = voci?.filter(risposta).length ?? 0
  useEffect(() => {
    if (voci) onConteggio?.(risposte, voci.length)
  }, [voci, risposte, onConteggio])

  const azione = async (fn: () => Promise<unknown>) => {
    try {
      await fn()
    } catch (e) {
      avviso.errore(messaggioErrore(e))
    }
    carica()
    void ricarica("tasks")
  }

  /** Aggiorna subito la voce sullo schermo e poi nel database. */
  const modifica = (v: VoceChecklist, patch: Patch, locale: Partial<VoceChecklist> = patch) => {
    setVoci((l) => l?.map((x) => (x.id === v.id ? { ...x, ...locale } : x)).sort((a, b) => a.ordine - b.ordine) ?? l)
    void azione(() => api.modificaVoce(v.id, patch))
  }

  const aggiungi = () => {
    const testo = nuova.trim()
    if (!testo) return
    setNuova("")
    const ordine = (voci?.[voci.length - 1]?.ordine ?? 0) + 1
    setVoci((v) => [
      ...(v ?? []),
      { id: `tmp-${ordine}`, task_id: t.id, testo, ordine, assegnatario: null, fatta_at: null, fatta_da: null, creato_at: new Date().toISOString(), esito: null, motivo: null, prossimo_passo: null, esito_at: null, esito_da: null },
    ])
    void azione(() => api.aggiungiVoce(t.id, testo, ordine))
  }

  /** Sposta la voce i di un posto (-1 su, +1 giù): il nuovo ordine sta a metà tra i vicini della nuova posizione. */
  const sposta = (i: number, verso: -1 | 1) => {
    if (!voci) return
    const j = i + verso
    if (j < 0 || j >= voci.length) return
    const [prima, dopo] = verso < 0 ? [voci[j - 1]?.ordine, voci[j].ordine] : [voci[j].ordine, voci[j + 1]?.ordine]
    const ordine = prima == null ? dopo! - 1 : dopo == null ? prima + 1 : (prima + dopo) / 2
    modifica(voci[i], { ordine })
  }

  if (!voci) return null
  const adesso = () => new Date().toISOString()
  if (!voci.length && !struttura) return null

  return (
    <section>
      {!compatta ? (
        <div className="mb-3 space-y-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h4 className="text-sm font-semibold">Checklist</h4>
            {voci.length ? (
              <span className={cn("text-xs font-medium tabular-nums", risposte === voci.length ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground")}>
                {risposte} di {voci.length}
              </span>
            ) : null}
            {voci.length ? (
              <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
                {bloccata ? <Lock className="h-3.5 w-3.5" /> : null}
                Si chiude solo con la checklist completa
                <Interruttore attivo={t.checklist_obbligatoria} disabilitato={bloccata} onCambia={(v) => void azioni.aggiorna(t.id, { checklist_obbligatoria: v })} />
              </label>
            ) : null}
          </div>
          {voci.length ? (
            <div className="h-2 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-emerald-500 transition-[width] duration-300" style={{ width: `${(risposte / voci.length) * 100}%` }} />
            </div>
          ) : null}
          {voci.length ? (
            <p className="text-xs text-muted-foreground">
              Tocca una voce quando è fatta. Con <Ellipsis className="inline h-3.5 w-3.5 align-text-bottom" /> la segni N/A (non serve oggi) o in sospeso con motivo e
              prossimo passo.{t.checklist_obbligatoria ? " Per completare l'attività serve una risposta su ogni voce." : ""}
              {bloccata ? " Le voci e il loro ordine li cambia solo un manager." : ""}
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="space-y-1.5">
        {voci.map((v, i) => (
          <VoceRiga
            key={v.id}
            v={v}
            numero={voci.length > 1 ? i + 1 : null}
            primo={i === 0}
            ultimo={i === voci.length - 1}
            struttura={struttura}
            onSpunta={() => (v.fatta_at ? modifica(v, { fatta_at: null }) : modifica(v, { fatta_at: adesso() }, { fatta_at: adesso(), esito: null, motivo: null, prossimo_passo: null }))}
            onNa={() => modifica(v, { esito: "na", motivo: null, prossimo_passo: null }, { esito: "na", motivo: null, prossimo_passo: null, fatta_at: null })}
            onSospesa={() => setSospesa(v)}
            onTogliEsito={() => modifica(v, { esito: null })}
            onSposta={(verso) => sposta(i, verso)}
            onTesto={(testo) => modifica(v, { testo })}
            onElimina={() => {
              setVoci((l) => l?.filter((x) => x.id !== v.id) ?? l)
              void azione(() => api.eliminaVoce(v.id))
            }}
          />
        ))}
      </div>
      {struttura ? (
        <div className="mt-1.5 flex items-center gap-3 rounded-xl border border-dashed border-border px-3 py-1 transition-colors focus-within:border-primary/60 focus-within:bg-background hover:border-muted-foreground/40">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 border-dashed border-muted-foreground/30 text-muted-foreground">
            <Plus className="h-4 w-4" />
          </span>
          <input
            value={nuova}
            onChange={(e) => setNuova(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && aggiungi()}
            placeholder="Aggiungi una voce"
            // 16px su telefono: sotto, iPhone ingrandisce la pagina quando si tocca il campo.
            className="h-10 min-w-0 flex-1 bg-transparent text-base outline-hidden placeholder:text-muted-foreground sm:text-sm"
          />
        </div>
      ) : null}
      <DialogoSospesa
        v={sospesa}
        onChiudi={() => setSospesa(null)}
        onSalva={(motivo, prossimo_passo) => {
          if (sospesa) modifica(sospesa, { esito: "sospesa", motivo, prossimo_passo }, { esito: "sospesa", motivo, prossimo_passo, fatta_at: null })
          setSospesa(null)
        }}
      />
    </section>
  )
}

/** Pallino della voce: numero se è da fare, spunta se fatta, trattino se N/A, pausa se in sospeso. */
function Pallino({ v, numero }: { v: VoceChecklist; numero: number | null }) {
  const na = v.esito === "na"
  const sospesa = v.esito === "sospesa"
  return (
    <span
      className={cn(
        "flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 text-xs font-semibold tabular-nums transition-colors",
        v.fatta_at
          ? "border-emerald-500 bg-emerald-500 text-white"
          : na
            ? "border-muted-foreground/30 bg-muted text-muted-foreground"
            : sospesa
              ? "border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300"
              : "border-muted-foreground/35 text-muted-foreground group-hover:border-primary group-hover:text-primary",
      )}
    >
      {v.fatta_at ? <Check className="h-4 w-4" strokeWidth={3} /> : na ? <Minus className="h-4 w-4" /> : sospesa ? <Pause className="h-3.5 w-3.5" /> : numero}
    </span>
  )
}

/**
 * Riga di una voce: tutta la riga (pallino e testo) segna fatta / da fare; il menu ⋯ dà N/A e in sospeso e,
 * a chi può cambiare la checklist, modifica del testo, spostamento ed eliminazione. Il testo va a capo intero.
 */
function VoceRiga({
  v,
  numero,
  primo,
  ultimo,
  struttura,
  onSpunta,
  onNa,
  onSospesa,
  onTogliEsito,
  onSposta,
  onTesto,
  onElimina,
}: {
  v: VoceChecklist
  numero: number | null
  primo: boolean
  ultimo: boolean
  /** Si possono cambiare testo, ordine e voci (non è una checklist del turno bloccata). */
  struttura: boolean
  onSpunta: () => void
  onNa: () => void
  onSospesa: () => void
  onTogliEsito: () => void
  onSposta: (verso: -1 | 1) => void
  onTesto: (s: string) => void
  onElimina: () => void
}) {
  const [inModifica, setInModifica] = useState(false)
  const [testo, setTesto] = useState(v.testo)
  const area = useRef<HTMLTextAreaElement | null>(null)
  // Esc annulla: il blur che arriva quando il campo sparisce non deve salvare.
  const annullato = useRef(false)
  useEffect(() => setTesto(v.testo), [v.testo])
  // Il menu, chiudendosi, rimette il fuoco sul suo bottone: il campo lo prende subito dopo.
  useEffect(() => {
    if (!inModifica) return
    annullato.current = false
    const id = window.setTimeout(() => {
      const el = area.current
      if (!el) return
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
    }, 60)
    return () => window.clearTimeout(id)
  }, [inModifica])

  const salva = () => {
    if (annullato.current) return
    const s = testo.trim()
    if (s && s !== v.testo) onTesto(s)
    else setTesto(v.testo)
    setInModifica(false)
  }
  const fatta = !!v.fatta_at
  const na = v.esito === "na"
  const sospesa = v.esito === "sospesa"
  const nuova = v.id.startsWith("tmp-")

  return (
    <div
      className={cn(
        "group flex items-start gap-1 rounded-xl border pr-1 transition-colors",
        fatta
          ? "border-emerald-500/25 bg-emerald-500/5"
          : sospesa
            ? "border-amber-500/35 bg-amber-500/5"
            : na
              ? "border-border/60 bg-muted/40"
              : "border-border bg-background hover:border-primary/40",
      )}
    >
      {inModifica ? (
        <div className="flex min-w-0 flex-1 items-start gap-3 py-2 pl-3">
          <Pallino v={v} numero={numero} />
          <AreaTesto
            ref={area}
            data-esc-annulla
            dettatura={false}
            value={testo}
            maxLength={500}
            righeMax={8}
            onChange={(e) => setTesto(e.target.value)}
            onBlur={salva}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault()
                salva()
              } else if (e.key === "Escape") {
                annullato.current = true
                setTesto(v.testo)
                setInModifica(false)
              }
            }}
            className="-my-1 py-1 text-base sm:text-sm"
          />
        </div>
      ) : (
        <button
          type="button"
          onClick={onSpunta}
          disabled={nuova}
          aria-pressed={fatta}
          className="flex min-h-12 min-w-0 flex-1 items-start gap-3 rounded-xl py-2.5 pl-3 text-left outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait"
        >
          <Pallino v={v} numero={numero} />
          <span className="min-w-0 flex-1 pt-0.5">
            <span
              className={cn(
                "block whitespace-pre-wrap break-words text-[15px] leading-snug sm:text-sm",
                fatta && "text-muted-foreground line-through decoration-muted-foreground/40",
                na && "text-muted-foreground",
              )}
            >
              {v.testo}
            </span>
            {fatta ? (
              <span className="mt-1 block text-xs text-emerald-700 dark:text-emerald-400">Fatta alle {oraRoma(v.fatta_at!)}</span>
            ) : na ? (
              <span className="mt-1 block text-xs text-muted-foreground">N/A · non serve oggi</span>
            ) : sospesa ? (
              <span className="mt-1 block text-xs">
                <span className="font-medium text-amber-700 dark:text-amber-300">In sospeso</span>
                <span className="text-muted-foreground">
                  {" "}
                  · {v.motivo} → {v.prossimo_passo}
                </span>
              </span>
            ) : null}
          </span>
        </button>
      )}
      <Menu
        trigger={
          <button
            type="button"
            disabled={nuova}
            className="mt-1.5 rounded-lg p-2.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30 sm:p-2"
            aria-label="Altre risposte e opzioni della voce"
          >
            <Ellipsis className="h-4 w-4" />
          </button>
        }
      >
        <MenuVoce onSeleziona={onSpunta}>{fatta ? <><Undo2 /> Segna da fare</> : <><Check /> Fatta</>}</MenuVoce>
        {na ? (
          <MenuVoce onSeleziona={onTogliEsito}>
            <X /> Togli N/A
          </MenuVoce>
        ) : (
          <MenuVoce onSeleziona={onNa}>
            <Minus /> Non serve oggi (N/A)
          </MenuVoce>
        )}
        <MenuVoce onSeleziona={onSospesa}>
          <Pause /> {sospesa ? "Modifica sospeso…" : "In sospeso…"}
        </MenuVoce>
        {sospesa ? (
          <MenuVoce onSeleziona={onTogliEsito}>
            <X /> Togli sospeso
          </MenuVoce>
        ) : null}
        {struttura ? (
          <>
            <MenuSeparatore />
            <MenuVoce onSeleziona={() => setInModifica(true)}>
              <Pencil /> Modifica testo
            </MenuVoce>
            <MenuVoce onSeleziona={() => onSposta(-1)} disabilitata={primo}>
              <ChevronUp /> Sposta su
            </MenuVoce>
            <MenuVoce onSeleziona={() => onSposta(1)} disabilitata={ultimo}>
              <ChevronDown /> Sposta giù
            </MenuVoce>
            <MenuSeparatore />
            <MenuVoce onSeleziona={onElimina} distruttiva>
              <Trash2 /> Togli voce
            </MenuVoce>
          </>
        ) : null}
      </Menu>
    </div>
  )
}

/** Mette (o modifica) una voce in sospeso: motivo e prossimo passo sono obbligatori. */
function DialogoSospesa({ v, onChiudi, onSalva }: { v: VoceChecklist | null; onChiudi: () => void; onSalva: (motivo: string, prossimo: string) => void }) {
  const [motivo, setMotivo] = useState("")
  const [prossimo, setProssimo] = useState("")
  useEffect(() => {
    setMotivo(v?.esito === "sospesa" ? (v.motivo ?? "") : "")
    setProssimo(v?.esito === "sospesa" ? (v.prossimo_passo ?? "") : "")
  }, [v])
  const valido = motivo.trim() !== "" && prossimo.trim() !== ""
  return (
    <Dialogo
      aperto={!!v}
      onChiudi={onChiudi}
      titolo="In sospeso"
      descrizione={v ? `“${v.testo}”: annota perché resta in sospeso e cosa fare dopo.` : undefined}
      piede={
        <>
          <Bottone variante="contorno" onClick={onChiudi}>
            Annulla
          </Bottone>
          <Bottone onClick={() => onSalva(motivo.trim(), prossimo.trim())} disabled={!valido}>
            Salva
          </Bottone>
        </>
      }
    >
      <div className="space-y-5">
        <div className="space-y-1.5">
          <Etichetta htmlFor="sospesa-motivo">Motivo</Etichetta>
          <AreaTesto id="sospesa-motivo" autoFocus value={motivo} maxLength={500} righeMax={5} onChange={(e) => setMotivo(e.target.value)} placeholder="Perché non si è potuto fare" />
        </div>
        <div className="space-y-1.5">
          <Etichetta htmlFor="sospesa-prossimo">Prossimo passo</Etichetta>
          <AreaTesto id="sospesa-prossimo" value={prossimo} maxLength={500} righeMax={5} onChange={(e) => setProssimo(e.target.value)} placeholder="Cosa fare e quando" />
        </div>
      </div>
    </Dialogo>
  )
}
