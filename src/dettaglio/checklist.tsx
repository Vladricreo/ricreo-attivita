"use client"

import { Check, ChevronDown, ChevronUp, Ellipsis, Minus, Pause, Plus, X } from "lucide-react"
import { useCallback, useEffect, useState } from "react"
import { useAttivita } from "../contesto"
import { messaggioErrore } from "../dati/api"
import type { Task, VoceChecklist } from "../tipi"
import { avviso } from "../ui/avvisi"
import { Bottone } from "../ui/bottone"
import { AreaTesto, Etichetta, Interruttore } from "../ui/campi"
import { cn } from "../ui/cn"
import { Dialogo } from "../ui/dialogo"
import { Menu, MenuVoce } from "../ui/menu"

type Patch = Partial<Pick<VoceChecklist, "testo" | "fatta_at" | "ordine" | "esito" | "motivo" | "prossimo_passo">>

/** Una voce ha una risposta se è fatta, N/A o in sospeso. */
const risposta = (v: VoceChecklist) => !!v.fatta_at || !!v.esito

/**
 * Checklist dentro l'attività (voci senza persone né date: per quelle ci sono le sottotask).
 * Le voci stanno in un ordine consigliato (riordinabile) e si chiudono come fatte, N/A ("non serve oggi")
 * o in sospeso con motivo e prossimo passo.
 */
export function Checklist({ t }: { t: Task }) {
  const { api, ricarica, azioni } = useAttivita()
  const [voci, setVoci] = useState<VoceChecklist[] | null>(null)
  const [nuova, setNuova] = useState("")
  const [sospesa, setSospesa] = useState<VoceChecklist | null>(null)

  const carica = useCallback(() => {
    api
      .checklist([t.id])
      .then(setVoci)
      .catch((e) => avviso.errore(messaggioErrore(e)))
  }, [api, t.id])

  // Si ricarica anche quando cambiano i conteggi (modifiche di altri in tempo reale).
  useEffect(() => carica(), [carica, t.n_checklist, t.n_checklist_fatte, t.n_checklist_risposte])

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
  const risposte = voci.filter(risposta).length
  const adesso = () => new Date().toISOString()

  return (
    <section>
      <div className="mb-2 flex items-center gap-2">
        <h4 className="text-sm font-semibold">Checklist</h4>
        {voci.length ? (
          <>
            <span className="text-xs tabular-nums text-muted-foreground">
              {risposte}/{voci.length}
            </span>
            <span className="h-1.5 w-20 overflow-hidden rounded-full bg-muted">
              <span className="block h-full rounded-full bg-emerald-500" style={{ width: `${(risposte / voci.length) * 100}%` }} />
            </span>
            <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
              Si chiude solo con la checklist completa
              <Interruttore attivo={t.checklist_obbligatoria} onCambia={(v) => void azioni.aggiorna(t.id, { checklist_obbligatoria: v })} />
            </label>
          </>
        ) : null}
      </div>
      {t.checklist_obbligatoria && voci.length ? <p className="-mt-1 mb-2 text-xs text-muted-foreground">Ogni voce va segnata fatta, N/A o in sospeso prima di completare.</p> : null}
      <div className="space-y-0.5">
        {voci.map((v, i) => (
          <VoceRiga
            key={v.id}
            v={v}
            numero={voci.length > 1 ? i + 1 : null}
            primo={i === 0}
            ultimo={i === voci.length - 1}
            onSpunta={() => (v.fatta_at ? modifica(v, { fatta_at: null }) : modifica(v, { fatta_at: adesso() }, { fatta_at: adesso(), esito: null, motivo: null, prossimo_passo: null }))}
            onNa={() => modifica(v, { esito: "na", motivo: null, prossimo_passo: null }, { esito: "na", motivo: null, prossimo_passo: null, fatta_at: null })}
            onSospesa={() => setSospesa(v)}
            onTogliEsito={() => modifica(v, { esito: null })}
            onSposta={(verso) => sposta(i, verso)}
            onTesto={(testo) => void azione(() => api.modificaVoce(v.id, { testo }))}
            onElimina={() => {
              setVoci((l) => l?.filter((x) => x.id !== v.id) ?? l)
              void azione(() => api.eliminaVoce(v.id))
            }}
          />
        ))}
      </div>
      <div className="mt-1 flex items-center gap-2">
        <Plus className="h-4 w-4 shrink-0 text-muted-foreground" />
        <input
          value={nuova}
          onChange={(e) => setNuova(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && aggiungi()}
          placeholder="Aggiungi una voce"
          className="h-8 min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-2 text-sm outline-hidden hover:border-border focus:border-input focus:bg-background focus:ring-1 focus:ring-ring"
        />
      </div>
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

/** Riga di una voce: numero, casella (fatta / N/A / in sospeso), testo modificabile, frecce, menu, elimina. */
function VoceRiga({
  v,
  numero,
  primo,
  ultimo,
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
  onSpunta: () => void
  onNa: () => void
  onSospesa: () => void
  onTogliEsito: () => void
  onSposta: (verso: -1 | 1) => void
  onTesto: (s: string) => void
  onElimina: () => void
}) {
  const [testo, setTesto] = useState(v.testo)
  useEffect(() => setTesto(v.testo), [v.testo])
  const na = v.esito === "na"
  const sospesa = v.esito === "sospesa"
  const comando = "rounded p-1.5 text-muted-foreground hover:text-foreground disabled:opacity-30 sm:p-1 sm:opacity-0 sm:group-hover:opacity-100"
  return (
    <div className="group rounded-md px-1 hover:bg-accent/40">
      <div className="flex items-center gap-2">
        {numero != null ? <span className="w-4 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{numero}.</span> : null}
        <button
          type="button"
          onClick={onSpunta}
          className={cn(
            "relative flex h-4 w-4 shrink-0 items-center justify-center rounded border after:absolute after:-inset-x-1 after:-inset-y-2.5 after:content-['']",
            v.fatta_at
              ? "border-emerald-500 bg-emerald-500 text-white"
              : na
                ? "border-muted-foreground/40 bg-muted text-muted-foreground"
                : sospesa
                  ? "border-amber-500 bg-amber-500/15 text-amber-600 dark:text-amber-400"
                  : "border-muted-foreground/40 hover:border-primary",
          )}
          aria-label={v.fatta_at ? "Segna da fare" : "Segna fatta"}
        >
          {v.fatta_at ? <Check className="h-3 w-3" /> : na ? <Minus className="h-3 w-3" /> : sospesa ? <Pause className="h-2.5 w-2.5" /> : null}
        </button>
        <input
          value={testo}
          onChange={(e) => setTesto(e.target.value)}
          onBlur={() => testo.trim() && testo.trim() !== v.testo && onTesto(testo.trim())}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          className={cn("h-7 min-w-0 flex-1 bg-transparent text-sm outline-hidden", (v.fatta_at || na) && "text-muted-foreground line-through")}
        />
        {na ? <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">N/A</span> : null}
        {sospesa ? <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">In sospeso</span> : null}
        <button type="button" onClick={() => onSposta(-1)} disabled={primo} className={comando} aria-label="Sposta su">
          <ChevronUp className="h-3.5 w-3.5" />
        </button>
        <button type="button" onClick={() => onSposta(1)} disabled={ultimo} className={comando} aria-label="Sposta giù">
          <ChevronDown className="h-3.5 w-3.5" />
        </button>
        <Menu
          trigger={
            <button type="button" className={comando} aria-label="Altre risposte">
              <Ellipsis className="h-3.5 w-3.5" />
            </button>
          }
        >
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
        </Menu>
        <button type="button" onClick={onElimina} className="rounded p-1.5 text-muted-foreground hover:text-destructive sm:p-1 sm:opacity-0 sm:group-hover:opacity-100" aria-label="Togli voce">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      {sospesa ? (
        <button type="button" onClick={onSospesa} className={cn("mb-1 block text-left text-xs text-amber-700 hover:underline dark:text-amber-300", numero != null ? "pl-12" : "pl-6")}>
          {v.motivo} <span className="text-muted-foreground">→</span> {v.prossimo_passo}
        </button>
      ) : null}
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
