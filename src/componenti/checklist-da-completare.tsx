"use client"

import { useCallback, useEffect, useState } from "react"
import { useAttivita } from "../contesto"
import { Checklist } from "../dettaglio/checklist"
import { vociMancanti } from "../regole"
import type { Task } from "../tipi"
import { Bottone } from "../ui/bottone"
import { cn } from "../ui/cn"
import { Dialogo } from "../ui/dialogo"

/**
 * Finestra che si apre quando si prova a completare un'attività con la checklist obbligatoria incompleta
 * (dal dettaglio, dalla lista, dalla bacheca): mostra le voci da segnare lì dentro e, quando hanno tutte una
 * risposta, la completa. La monta il provider: nessun lavoro nelle app.
 */
export function ChecklistDaCompletare({ t: iniziale, onChiudi }: { t: Task | null; onChiudi: () => void }) {
  const { tasks, azioni } = useAttivita()
  // Versione aggiornata dell'attività (le risposte cambiano i conteggi mentre la finestra è aperta).
  const t = iniziale ? (tasks?.find((x) => x.id === iniziale.id) ?? iniziale) : null
  const [conto, setConto] = useState<{ risposte: number; totale: number } | null>(null)
  const [invio, setInvio] = useState(false)
  useEffect(() => setConto(null), [iniziale?.id])
  const onConteggio = useCallback((risposte: number, totale: number) => setConto({ risposte, totale }), [])

  if (!t) return null
  const totale = conto?.totale ?? t.n_checklist
  const risposte = conto?.risposte ?? t.n_checklist_risposte
  const mancano = conto ? Math.max(0, totale - risposte) : vociMancanti(t)

  const completa = async () => {
    setInvio(true)
    // I conteggi della finestra sono già quelli giusti, anche se la lista non si è ancora aggiornata.
    const fatto = await azioni.completa({ ...t, n_checklist: totale, n_checklist_risposte: risposte })
    setInvio(false)
    if (fatto) onChiudi()
  }

  return (
    <Dialogo
      aperto
      onChiudi={onChiudi}
      titolo="Prima di completare"
      descrizione={
        <>
          <span className="font-medium text-foreground">{t.titolo}</span>: ogni voce va segnata fatta, N/A o in sospeso.
        </>
      }
      piede={
        <>
          <Bottone variante="contorno" onClick={onChiudi}>
            Non ora
          </Bottone>
          <Bottone onClick={() => void completa()} disabled={mancano > 0 || invio}>
            {mancano > 0 ? (mancano === 1 ? "Manca 1 voce" : `Mancano ${mancano} voci`) : t.ricorrenza_unita ? "Fatta, passa alla prossima" : "Completa"}
          </Bottone>
        </>
      }
    >
      <div className="space-y-4">
        <div className="space-y-1.5">
          <div className="flex items-baseline justify-between text-xs">
            <span className="text-muted-foreground">Risposte</span>
            <span className={cn("font-medium tabular-nums", mancano === 0 ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground")}>
              {risposte} di {totale}
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-emerald-500 transition-[width] duration-300" style={{ width: `${totale ? (risposte / totale) * 100 : 0}%` }} />
          </div>
        </div>
        <Checklist t={t} compatta onConteggio={onConteggio} />
      </div>
    </Dialogo>
  )
}
