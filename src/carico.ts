import { aggiungiGiorniIso, assenzaDi, GIORNI_BREVI, giorniTraIso, giornoLavorativo, giornoSettimana, oggiIso } from "./regole"
import type { Assenza } from "./tipi"

export type LivelloCarico = "libera" | "impegnata" | "piena"

/** Soglie (per giorno e per persona): si raggiunge il livello con le attività OPPURE con i minuti stimati. */
export const SOGLIE_CARICO = { impegnata: { attivita: 3, minuti: 240 }, piena: { attivita: 5, minuti: 360 } } as const

export type CaricoGiorno = { in_scadenza: number; su_piu_giorni: number; routine: number; minuti: number }
export type CaricoPersona = { giorni: Record<string, CaricoGiorno>; scadute: number }
/** Carico per user_id. */
export type MappaCarico = Record<string, CaricoPersona>
/** Riga restituita da tasks.carico (giorno null = riga con le sole scadute). */
export type RigaCarico = { user_id: string; giorno: string | null; in_scadenza: number; su_piu_giorni: number; routine: number; minuti: number; scadute: number }

const ZERO: CaricoGiorno = { in_scadenza: 0, su_piu_giorni: 0, routine: 0, minuti: 0 }

/** Raggruppa le righe di tasks.carico per persona e giorno; la riga senza giorno porta le scadute. */
export function mappaDaRighe(righe: RigaCarico[]): MappaCarico {
  const m: MappaCarico = {}
  for (const r of righe) {
    const p = (m[r.user_id] ??= { giorni: {}, scadute: 0 })
    if (r.giorno == null) p.scadute += r.scadute
    else p.giorni[r.giorno.slice(0, 10)] = { in_scadenza: r.in_scadenza, su_piu_giorni: r.su_piu_giorni, routine: r.routine, minuti: r.minuti }
  }
  return m
}

/** Livello di un giorno: vince il più alto tra numero di attività in scadenza e minuti stimati. */
export function livelloCarico(g: Pick<CaricoGiorno, "in_scadenza" | "minuti"> | null | undefined): LivelloCarico {
  if (!g) return "libera"
  const { piena, impegnata } = SOGLIE_CARICO
  if (g.in_scadenza >= piena.attivita || g.minuti >= piena.minuti) return "piena"
  if (g.in_scadenza >= impegnata.attivita || g.minuti >= impegnata.minuti) return "impegnata"
  return "libera"
}

/** Carico di una persona in un giorno (tutti zeri se non c'è nulla). */
export function caricoDi(m: MappaCarico | null | undefined, userId: string, giorno: string): CaricoGiorno {
  return m?.[userId]?.giorni[giorno] ?? ZERO
}

/** Il giorno com'era, più questa attività: le routine contano a parte e non aggiungono minuti. */
export function conQuesta(g: CaricoGiorno, questa: { minuti: number | null; routine: boolean }): CaricoGiorno {
  if (questa.routine) return { ...g, routine: g.routine + 1 }
  return { ...g, in_scadenza: g.in_scadenza + 1, minuti: g.minuti + (questa.minuti ?? 0) }
}

/** `prima` giorni lavorativi prima di `giorno`, `giorno` stesso e `dopo` giorni lavorativi dopo (salta weekend e feste). */
export function giorniLavorativiIntorno(giorno: string, prima: number, dopo: number): string[] {
  const passo = (verso: 1 | -1, n: number) => {
    const out: string[] = []
    let d = giorno
    while (out.length < n) {
      d = aggiungiGiorniIso(d, verso)
      if (giornoLavorativo(d)) out.push(d)
    }
    return out
  }
  return [...passo(-1, prima).reverse(), giorno, ...passo(1, dopo)]
}

/**
 * Il giorno lavorativo vicino a `giorno` (due prima, due dopo, mai nel passato né prima di `minimo`, di solito la data di inizio) in cui TUTTE le persone sono
 * presenti e restano "libere" aggiungendo questa attività; il più vicino, a pari distanza il precedente. Null se nessuno.
 */
export function giornoPiuLeggero(
  m: MappaCarico,
  persone: string[],
  giorno: string,
  assenze: Assenza[] | null,
  questa: { minuti: number | null; routine: boolean },
  oggi: string = oggiIso(),
  minimo?: string | null,
): string | null {
  const validi = giorniLavorativiIntorno(giorno, 2, 2).filter(
    (d) =>
      d !== giorno &&
      d >= oggi &&
      (!minimo || d >= minimo) &&
      persone.every((p) => !assenzaDi(assenze, p, d) && livelloCarico(conQuesta(caricoDi(m, p, d), questa)) === "libera"),
  )
  let migliore: string | null = null
  let distanza = Infinity
  for (const d of validi) {
    const dist = Math.abs(giorniTraIso(giorno, d))
    if (dist < distanza) {
      migliore = d
      distanza = dist
    }
  }
  return migliore
}

const GIORNI_LUNGHI = ["lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato", "domenica"]

/** "giovedì 10": giorno della settimana e numero del giorno, minuscolo (con `maiuscola` l'iniziale è maiuscola). */
export function nomeGiorno(iso: string, maiuscola = false): string {
  const n = GIORNI_LUNGHI[giornoSettimana(iso)]
  return `${maiuscola ? n.charAt(0).toUpperCase() + n.slice(1) : n} ${Number(iso.slice(8, 10))}`
}

/** "gio 10": giorno della settimana abbreviato e numero del giorno (per i segni compatti). */
export function nomeGiornoBreve(iso: string): string {
  return `${GIORNI_BREVI[giornoSettimana(iso)]} ${Number(iso.slice(8, 10))}`
}
