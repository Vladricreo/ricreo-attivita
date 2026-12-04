import { describe, expect, test } from "bun:test"
import { caricoDi, conQuesta, giorniLavorativiIntorno, giornoPiuLeggero, livelloCarico, mappaDaRighe, nomeGiornoBreve } from "../src/carico"

describe("carico di lavoro", () => {
  test("livelli e soglie", () => {
    expect(livelloCarico({ in_scadenza: 2, minuti: 239 })).toBe("libera")
    expect(livelloCarico({ in_scadenza: 3, minuti: 0 })).toBe("impegnata")
    expect(livelloCarico({ in_scadenza: 2, minuti: 300 })).toBe("impegnata") // vince il più alto
    expect(livelloCarico({ in_scadenza: 5, minuti: 0 })).toBe("piena")
    expect(livelloCarico({ in_scadenza: 1, minuti: 360 })).toBe("piena")
    expect(livelloCarico(undefined)).toBe("libera")
  })
  test("conQuesta aggiunge 1 e i minuti, ma non se è routine", () => {
    const g = { in_scadenza: 4, su_piu_giorni: 0, routine: 2, minuti: 60 }
    expect(conQuesta(g, { minuti: 30, routine: false })).toEqual({ ...g, in_scadenza: 5, minuti: 90 })
    expect(conQuesta(g, { minuti: 30, routine: true })).toEqual({ ...g, routine: 3 })
  })
  test("mappaDaRighe: scadute dalla riga senza giorno", () => {
    const m = mappaDaRighe([
      { user_id: "u", giorno: "2030-01-09", in_scadenza: 2, su_piu_giorni: 0, routine: 0, minuti: 0, scadute: 0 },
      { user_id: "u", giorno: null, in_scadenza: 0, su_piu_giorni: 0, routine: 0, minuti: 0, scadute: 3 },
    ])
    expect(m.u.scadute).toBe(3)
    expect(caricoDi(m, "u", "2030-01-09").in_scadenza).toBe(2)
    expect(caricoDi(m, "u", "2030-01-10").in_scadenza).toBe(0)
  })
  test("giorni lavorativi intorno saltano weekend e feste", () => {
    expect(giorniLavorativiIntorno("2030-01-07", 2, 2)).toEqual(["2030-01-03", "2030-01-04", "2030-01-07", "2030-01-08", "2030-01-09"])
  })
  test("giorno più leggero: prima della scadenza, mai assente, mai nel passato", () => {
    // u pieno il 9, 1 attività l'8 (assente), 0 il 7, 0 il 10
    const m = mappaDaRighe([{ user_id: "u", giorno: "2030-01-09", in_scadenza: 5, su_piu_giorni: 0, routine: 0, minuti: 0, scadute: 0 }])
    const assenze = [{ id: "a", user_id: "u", dal: "2030-01-08", al: "2030-01-08", motivo: "Ferie", creato_da: null, creato_at: "" }]
    const questa = { minuti: null, routine: false }
    expect(giornoPiuLeggero(m, ["u"], "2030-01-09", assenze, questa, "2030-01-01")).toBe("2030-01-10") // 8 assente; 10 dista 1, 7 dista 2
    expect(giornoPiuLeggero(m, ["u"], "2030-01-09", [], questa, "2030-01-01")).toBe("2030-01-08") // a pari distanza vince prima
    expect(giornoPiuLeggero(m, ["u"], "2030-01-09", [], questa, "2030-01-09")).toBe("2030-01-10") // niente passato
    expect(giornoPiuLeggero(m, ["u"], "2030-01-09", [], questa, "2030-01-01", "2030-01-09")).toBe("2030-01-10") // mai prima dell'inizio
  })

  test("nome breve del giorno", () => {
    expect(nomeGiornoBreve("2026-12-10")).toBe("gio 10")
    expect(nomeGiornoBreve("2026-12-07")).toBe("lun 7")
  })
})
