import { describe, it, expect } from 'vitest'
import { computeLedger } from '../../src/domain/ledger'
import { buildComputedScenario } from '../../src/domain/plan'
import type { CreditCard, Movement } from '../../src/domain/types'

const card = (id: string, limit: number, position = 0): CreditCard => ({
  id,
  name: id,
  limit,
  color: '#000',
  position,
})

let order = 0
function mv(p: Partial<Movement> & { amount: number }): Movement {
  return {
    id: `m${order}`,
    scenarioId: 's',
    kind: 'delta',
    name: 'x',
    included: true,
    weekStart: '2026-05-25',
    order: order++,
    ...p,
  }
}

describe('enrutado débito/crédito', () => {
  it('usa crédito SOLO cuando pagar con débito te dejaría en rojo', () => {
    const pts = computeLedger(
      [
        mv({ name: 'inicio', kind: 'anchor', amount: 100000 }), // $1,000 líquido
        mv({ name: 'chico', amount: -30000, creditEligible: true }), // débito (queda $700)
        mv({ name: 'grande', amount: -120000, creditEligible: true }), // $700-$1,200<0 → crédito
      ],
      [card('visa', 500000)],
    )
    expect(pts[1].chargedToCardId).toBeUndefined()
    expect(pts[1].balanceAfter).toBe(70000)
    expect(pts[2].chargedToCardId).toBe('visa')
    expect(pts[2].balanceAfter).toBe(70000) // el líquido no cambió
    expect(pts[2].cardDebtAfter['visa']).toBe(120000)
  })

  it('un gasto NO elegible se va a rojo aunque haya crédito disponible', () => {
    const pts = computeLedger(
      [
        mv({ name: 'inicio', kind: 'anchor', amount: 100000 }),
        mv({ name: 'renta', amount: -120000, creditEligible: false }),
      ],
      [card('visa', 500000)],
    )
    expect(pts[1].chargedToCardId).toBeUndefined()
    expect(pts[1].balanceAfter).toBe(-20000)
    expect(pts[1].cardDebtAfter['visa']).toBe(0)
  })

  it('pagar la tarjeta baja el líquido y regresa el crédito disponible', () => {
    const pts = computeLedger(
      [
        mv({ name: 'inicio', kind: 'anchor', amount: 100000 }), // líquido 1000
        mv({ name: 'compra', amount: -150000, creditEligible: true }), // 1000-1500<0 → crédito, deuda 1500
        mv({ name: 'pago visa', amount: -50000, payCardId: 'visa' }), // abona 500 → deuda 1000, líquido 500
      ],
      [card('visa', 500000)],
    )
    const last = pts[pts.length - 1]
    expect(last.balanceAfter).toBe(50000)
    expect(last.cardDebtAfter['visa']).toBe(100000) // 150000 - 50000 (regresó crédito)
  })

  it('elige la primera tarjeta de la jerarquía que alcance (no la de más crédito)', () => {
    const pts = computeLedger(
      [
        mv({ name: 'inicio', kind: 'anchor', amount: 0 }),
        mv({ name: 'compra', amount: -50000, creditEligible: true }),
      ],
      [card('a', 100000, 0), card('b', 300000, 1)],
    )
    expect(pts[1].chargedToCardId).toBe('a') // 'a' va primero en la jerarquía y alcanza
    expect(pts[1].cardDebtAfter['a']).toBe(50000)
    expect(pts[1].cardDebtAfter['b']).toBe(0)
  })

  it('si la primera tarjeta no alcanza, pasa a la siguiente de la jerarquía', () => {
    const pts = computeLedger(
      [
        mv({ name: 'inicio', kind: 'anchor', amount: 0 }),
        mv({ name: 'compra', amount: -50000, creditEligible: true }),
      ],
      [card('chica', 30000, 0), card('grande', 300000, 1)],
    )
    expect(pts[1].chargedToCardId).toBe('grande') // 'chica' no cubre 50000 → siguiente
  })

  it('un anchor de tarjeta fija su deuda real sin tocar el líquido', () => {
    const pts = computeLedger(
      [
        mv({ name: 'inicio', kind: 'anchor', amount: 100000 }),
        mv({ name: 'saldo real visa', kind: 'anchor', amount: 200000, accountId: 'visa' }),
      ],
      [card('visa', 500000)],
    )
    const last = pts[pts.length - 1]
    expect(last.cardDebtAfter['visa']).toBe(200000)
    expect(last.balanceAfter).toBe(100000)
  })

  it('buildComputedScenario expone cardStates (deuda y disponible)', () => {
    const computed = buildComputedScenario({
      movements: [
        mv({ name: 'inicio', kind: 'anchor', amount: 0 }),
        mv({ name: 'compra', amount: -50000, creditEligible: true }),
      ],
      cards: [card('visa', 500000)],
      horizon: { start: '2026-05-25', end: '2026-05-31' },
    })
    expect(computed.cardStates).toHaveLength(1)
    expect(computed.cardStates[0].debt).toBe(50000)
    expect(computed.cardStates[0].available).toBe(450000)
  })

  it('un evento de bloqueo apaga la tarjeta a partir de ahí', () => {
    const pts = computeLedger(
      [
        mv({ name: 'inicio', kind: 'anchor', amount: 0, weekStart: '2026-05-25' }),
        mv({ name: 'compra A', amount: -50000, creditEligible: true, weekStart: '2026-05-25' }), // sem 1 → crédito
        mv({ name: 'bloquear', amount: 0, cardBlock: { cardId: 'visa', blocked: true }, weekStart: '2026-06-01' }),
        mv({ name: 'compra B', amount: -50000, creditEligible: true, weekStart: '2026-06-01' }), // sem 2, apagada → débito (rojo)
      ],
      [card('visa', 500000)],
    )
    expect(pts[1].chargedToCardId).toBe('visa')
    expect(pts[3].chargedToCardId).toBeUndefined()
    expect(pts[3].balanceAfter).toBe(-50000)
  })

  it('un evento de reactivación vuelve a encender la tarjeta', () => {
    const pts = computeLedger(
      [
        mv({ name: 'inicio', kind: 'anchor', amount: 0 }),
        mv({ name: 'bloquear', amount: 0, cardBlock: { cardId: 'visa', blocked: true } }),
        mv({ name: 'reactivar', amount: 0, cardBlock: { cardId: 'visa', blocked: false } }),
        mv({ name: 'compra', amount: -50000, creditEligible: true }), // encendida → crédito
      ],
      [card('visa', 500000)],
    )
    expect(pts[3].chargedToCardId).toBe('visa')
  })

  it('una tarjeta apagada por evento SÍ puede pagarse', () => {
    const pts = computeLedger(
      [
        mv({ name: 'inicio', kind: 'anchor', amount: 100000 }),
        mv({ name: 'deuda real visa', kind: 'anchor', amount: 80000, accountId: 'visa' }),
        mv({ name: 'bloquear', amount: 0, cardBlock: { cardId: 'visa', blocked: true } }),
        mv({ name: 'pago visa', amount: -50000, payCardId: 'visa' }),
      ],
      [card('visa', 500000)],
    )
    const last = pts[pts.length - 1]
    expect(last.cardDebtAfter['visa']).toBe(30000)
    expect(last.balanceAfter).toBe(50000)
  })
})

describe('pago recurrente a tarjeta', () => {
  const rec = (k: number) => ({ kind: 'recurrence' as const, ruleId: 'r1', occurrenceKey: `r1@${k}` })

  it('paga lo pactado, recorta el último pago a lo que falta y desaparece con la deuda en 0', () => {
    const pts = computeLedger(
      [
        mv({ name: 'inicio', kind: 'anchor', amount: 1000000 }),
        mv({ name: 'deuda visa', kind: 'anchor', amount: 250000, accountId: 'visa' }),
        mv({ name: 'pago', amount: -100000, payCardId: 'visa', source: rec(1) }),
        mv({ name: 'pago', amount: -100000, payCardId: 'visa', source: rec(2) }),
        mv({ name: 'pago', amount: -100000, payCardId: 'visa', source: rec(3) }), // solo faltan 500
        mv({ name: 'pago', amount: -100000, payCardId: 'visa', source: rec(4) }), // deuda 0 → no aplica
      ],
      [card('visa', 500000)],
    )
    const pagos = pts.filter((p) => p.movement.payCardId)
    expect(pagos.map((p) => p.movement.amount)).toEqual([-100000, -100000, -50000])
    const last = pts[pts.length - 1]
    expect(last.cardDebtAfter['visa']).toBe(0)
    expect(last.balanceAfter).toBe(1000000 - 250000)
  })

  it('cuando la deuda llega a 0 la serie termina: aunque vuelva a haber deuda, no regresa', () => {
    const pts = computeLedger(
      [
        mv({ name: 'inicio', kind: 'anchor', amount: 1000000 }),
        mv({ name: 'deuda visa', kind: 'anchor', amount: 100000, accountId: 'visa' }),
        mv({ name: 'pago', amount: -100000, payCardId: 'visa', source: rec(1) }), // deuda → 0, termina
        mv({ name: 'compra', amount: -30000, creditEligible: true, cashEligible: false, debitEligible: false }),
        mv({ name: 'pago', amount: -100000, payCardId: 'visa', source: rec(2) }), // ya no aplica
      ],
      [card('visa', 500000)],
    )
    const pagos = pts.filter((p) => p.movement.payCardId)
    expect(pagos.map((p) => p.movement.amount)).toEqual([-100000])
    expect(pts[pts.length - 1].cardDebtAfter['visa']).toBe(30000)
  })

  it('un pago a tarjeta suelto (no recurrente) se aplica completo como antes', () => {
    const pts = computeLedger(
      [mv({ name: 'inicio', kind: 'anchor', amount: 100000 }), mv({ name: 'pago', amount: -50000, payCardId: 'visa' })],
      [card('visa', 500000)],
    )
    expect(pts[pts.length - 1].balanceAfter).toBe(50000)
  })
})
