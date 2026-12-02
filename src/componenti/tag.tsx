"use client"

import { Archive, Check, Pencil, Plus, RotateCcw, Trash2 } from "lucide-react"
import { useState, type ReactNode } from "react"
import { colore, ELENCO_COLORI } from "../colori"
import { useAttivita } from "../contesto"
import { messaggioErrore } from "../dati/api"
import { eAdmin, eManager } from "../regole"
import type { Colore, Tag } from "../tipi"
import { avviso } from "../ui/avvisi"
import { Bottone } from "../ui/bottone"
import { Campo } from "../ui/campi"
import { cn } from "../ui/cn"
import { Popover } from "../ui/popover"

/** Nome di un tag confrontabile: senza spazi ai lati e senza badare alle maiuscole (come l'indice unico nel database). */
export const chiaveTag = (nome: string) => nome.trim().toLocaleLowerCase("it")

/** Colore per un tag nuovo: il meno usato tra quelli esistenti (grigio escluso), così i tag si distinguono. */
export function coloreNuovoTag(tag: Tag[]): Colore {
  const usati = new Map<Colore, number>()
  for (const g of tag) usati.set(g.colore, (usati.get(g.colore) ?? 0) + 1)
  return ELENCO_COLORI.filter((c) => c !== "slate").sort((a, b) => (usati.get(a) ?? 0) - (usati.get(b) ?? 0))[0]
}

/** Rinominare, ricolorare, archiviare ed eliminare i tag spetta ad admin e manager (lo controlla anche il database). */
export function useGestioneTag(): boolean {
  const { me, persona } = useAttivita()
  const io = persona(me)
  return eAdmin(io) || eManager(io)
}

/** Etichetta di un tag a colore pieno, con testo nero o bianco in base al colore. */
export function EtichettaTag({ g, piccolo, className }: { g: Tag; piccolo?: boolean; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex max-w-[10rem] items-center truncate rounded-full border font-medium",
        piccolo ? "px-1.5 py-0 text-[10px] leading-4" : "px-2 py-0.5 text-[11px]",
        colore(g.colore).pieno,
        g.archiviato_at && "opacity-60 line-through",
        className,
      )}
    >
      <span className="truncate">{g.nome}</span>
    </span>
  )
}

/**
 * Modifica di un tag: nome, colore, archivia/ripristina, elimina (con conferma).
 * Ogni cambio si salva subito; `onFatto` arriva dopo l'eliminazione o il salvataggio del nome.
 */
export function EditorTag({ g, onFatto }: { g: Tag; onFatto?: () => void }) {
  const { api, ricarica } = useAttivita()
  const [nome, setNome] = useState(g.nome)
  const [occupato, setOccupato] = useState(false)

  const esegui = async (fn: () => Promise<unknown>, dopo?: () => void) => {
    setOccupato(true)
    try {
      await fn()
      await ricarica("base")
      dopo?.()
    } catch (e) {
      avviso.errore(messaggioErrore(e))
    } finally {
      setOccupato(false)
    }
  }

  const salvaNome = () => {
    const n = nome.trim()
    if (!n || n === g.nome) return onFatto?.()
    void esegui(() => api.salvaTag({ id: g.id, nome: n }), onFatto)
  }

  const elimina = async () => {
    let n = 0
    try {
      n = await api.quanteConTag(g.id)
    } catch {
      // Il conteggio serve solo per la domanda: si chiede comunque.
    }
    // Il conteggio vede solo le attività visibili a chi elimina (non le personali degli altri, ad esempio).
    const quante = n ? `È su ${n === 1 ? "1 attività" : `${n} attività`} tra quelle che vedi.` : "Non è su nessuna attività tra quelle che vedi."
    if (!window.confirm(`Eliminare il tag «${g.nome}»? ${quante} Verrà tolto da tutte le attività che lo hanno. Non si può annullare.`)) return
    await esegui(() => api.eliminaTag(g.id), onFatto)
  }

  return (
    <div className="space-y-2">
      <Campo
        value={nome}
        maxLength={30}
        autoFocus
        className="h-8"
        onChange={(e) => setNome(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault()
            salvaNome()
          }
        }}
      />
      <div className="grid grid-cols-7 gap-1.5">
        {ELENCO_COLORI.map((c) => (
          <button
            key={c}
            type="button"
            disabled={occupato}
            onClick={() => void esegui(() => api.salvaTag({ id: g.id, colore: c }))}
            className={cn("flex h-6 w-6 items-center justify-center rounded-full", colore(c).pieno, c === g.colore && "ring-2 ring-foreground ring-offset-1 ring-offset-background")}
            aria-label={c}
          >
            {c === g.colore ? <Check className="h-3.5 w-3.5" /> : null}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-1">
        <Bottone
          variante="fantasma"
          misura="sm"
          disabled={occupato}
          onClick={() => void esegui(() => api.salvaTag({ id: g.id, archiviato_at: g.archiviato_at ? null : new Date().toISOString() }))}
        >
          {g.archiviato_at ? <RotateCcw /> : <Archive />} {g.archiviato_at ? "Ripristina" : "Archivia"}
        </Bottone>
        <Bottone variante="fantasma" misura="sm" disabled={occupato} className="text-destructive" onClick={() => void elimina()}>
          <Trash2 /> Elimina
        </Bottone>
        <Bottone misura="sm" disabled={occupato || !nome.trim()} onClick={salvaNome}>
          Salva
        </Bottone>
      </div>
    </div>
  )
}

/**
 * Sceglie i tag di un'attività (più di uno): ricerca, spunta e "Crea «…»" se il nome non c'è ancora.
 * Admin e manager hanno la matita per modificare o eliminare un tag senza uscire dal selettore.
 * I tag archiviati non si propongono più, ma restano in elenco (da togliere) se l'attività li ha.
 */
export function SelettoreTag({ valore, onCambia, trigger }: { valore: string[]; onCambia: (ids: string[]) => void; trigger: ReactNode }) {
  const { base, api, ricarica } = useAttivita()
  const gestisce = useGestioneTag()
  const [aperto, setAperto] = useState(false)
  const [cerca, setCerca] = useState("")
  const [creando, setCreando] = useState(false)
  const [inModifica, setInModifica] = useState<string | null>(null)
  const tutti = base?.tag ?? []
  const filtro = chiaveTag(cerca)
  const elenco = tutti.filter((g) => (!g.archiviato_at || valore.includes(g.id)) && (!filtro || chiaveTag(g.nome).includes(filtro)))
  const uguale = filtro ? tutti.find((g) => chiaveTag(g.nome) === filtro) : undefined

  const cambia = (id: string) => onCambia(valore.includes(id) ? valore.filter((x) => x !== id) : [...valore, id])

  /** Crea il tag col colore meno usato e lo mette subito; se il nome c'è già (non archiviato) usa quello. */
  const crea = async () => {
    const nome = cerca.trim()
    if (!nome || creando) return
    if (uguale) {
      if (!uguale.archiviato_at && !valore.includes(uguale.id)) onCambia([...valore, uguale.id])
      setCerca("")
      return
    }
    setCreando(true)
    try {
      const nuovo = await api.creaTag(nome, coloreNuovoTag(tutti))
      onCambia([...valore, nuovo.id])
      setCerca("")
      await ricarica("base")
    } catch (e) {
      avviso.errore(messaggioErrore(e))
    } finally {
      setCreando(false)
    }
  }

  return (
    <Popover
      trigger={trigger}
      aperto={aperto}
      onCambia={(a) => {
        setAperto(a)
        if (!a) {
          setCerca("")
          setInModifica(null)
        }
      }}
      className="w-72 p-1"
    >
      <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Tag</div>
      <div className="px-1 pb-1">
        <Campo
          autoFocus
          value={cerca}
          maxLength={30}
          placeholder="Cerca o crea un tag…"
          className="h-8"
          onChange={(e) => setCerca(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault()
              // Invio aggiunge o crea, mai toglie: con un nome già esistente lo mette, altrimenti lo crea.
              void crea()
            }
          }}
        />
      </div>
      <div className="max-h-72 overflow-y-auto">
        {elenco.map((g) =>
          inModifica === g.id ? (
            <div key={g.id} className="m-1 rounded-md border border-border p-2">
              <EditorTag g={g} onFatto={() => setInModifica(null)} />
            </div>
          ) : (
            <div key={g.id} className={cn("group flex items-center rounded-md hover:bg-accent", valore.includes(g.id) && "bg-accent/60")}>
              <button
                type="button"
                disabled={creando}
                onClick={() => cambia(g.id)}
                className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-sm disabled:opacity-50"
              >
                <EtichettaTag g={g} />
                <span className="flex-1" />
                {valore.includes(g.id) ? <Check className="h-4 w-4 shrink-0 text-primary" /> : null}
              </button>
              {gestisce ? (
                <button
                  type="button"
                  onClick={() => setInModifica(g.id)}
                  className="mr-1 rounded p-1 text-muted-foreground opacity-100 hover:bg-background hover:text-foreground sm:opacity-0 sm:group-hover:opacity-100"
                  aria-label={`Modifica il tag ${g.nome}`}
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
          ),
        )}
        {!elenco.length && !filtro ? <div className="px-2 py-1.5 text-sm text-muted-foreground">Nessun tag: scrivi un nome per crearlo.</div> : null}
        {filtro && !uguale ? (
          <button
            type="button"
            disabled={creando}
            onClick={() => void crea()}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent disabled:opacity-50"
          >
            <Plus className="h-4 w-4 text-muted-foreground" />
            <span className="flex-1 truncate">Crea «{cerca.trim()}»</span>
          </button>
        ) : null}
        {uguale?.archiviato_at && !valore.includes(uguale.id) ? (
          <div className="px-2 py-1.5 text-xs text-muted-foreground">
            «{uguale.nome}» è archiviato: {gestisce ? "ripristinalo da Impostazioni → Tag" : "un admin o un manager può ripristinarlo"}.
          </div>
        ) : null}
      </div>
    </Popover>
  )
}
