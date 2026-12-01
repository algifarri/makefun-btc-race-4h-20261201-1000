// Momentum-pulse scalp bot for cbBTC on agent-fun/bars-replay/v1.
//
// Design (fresh for this race; no trailing-high dip buying):
//
//   Two tranche kinds, both long only, both entered on a short momentum
//   pulse and exited on a trailing stop, a hard stop, or a max hold:
//
//   - TREND ($200, at most 3 open): buys when the close rose at least
//     8 bps over the last 5 bars, the fast EMA (9) sits above the slow
//     EMA (26), and the 60-bar return is under 50 bps (not chasing an
//     already-extended run). Exits on a 50 bps trailing stop under the
//     tranche's peak close, a 100 bps hard stop under its fill, or after
//     240 bars. This is the money maker: it rides the tape's drift while
//     the trailing stop banks the move.
//   - FILLER ($150, at most 3 open): a pace keeper, not a money maker.
//     It only buys while the trade count lags one trade per 10 bars
//     (trades * 10 < bars elapsed, from bar 40 on), on a 3-bar rise of
//     at least 8 bps, with no trend filter at all — in a falling window
//     it still buys the small bounces, because missing the 20-trade bar
//     costs the whole prize while each filler round trip costs cents.
//     Exits on a 20 bps trailing stop, a 60 bps hard stop, or after
//     45 bars. $150 (not $100) so every exit stays above the $100
//     minimum-notional floor for a partial sell even after fees.
//
//   All money is integer micro-USDC (bigint); all price ratios are
//   float64 on closes only, so the same bars give the same orders, run
//   after run. No clock, no network, no randomness: every order carries
//   an explicit client id, and fills are matched to tranches by it.

import {
  runBars,
  type BarsState,
  type Batch,
  type BuyInput,
  type SellInput,
} from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MAX_SLIPPAGE_BPS = 100;

// --- trend tranche -------------------------------------------------------
const TREND_SIZE = 200_000_000n; // $200 in micro-USDC
const TREND_MAX = 3;
const TREND_COOL_BARS = 2;
const TREND_PULSE_BPS = 8; // 5-bar rise that triggers a buy
const TREND_MAX_RUN_BPS = 50; // 60-bar return must stay under this
const TREND_TRAIL_BPS = 50;
const TREND_STOP_BPS = 100;
const TREND_MAX_AGE = 240;

// --- filler tranche ------------------------------------------------------
const FILLER_SIZE = 150_000_000n; // $150, safely above the $100 min notional
const FILLER_MAX = 3;
const FILLER_COOL_BARS = 3;
const FILLER_PULSE_BPS = 8; // 3-bar rise that triggers a buy
const FILLER_MIN_BAR = 40; // pace keeping starts here
const FILLER_PACE_BARS = 10; // one trade per 10 bars
const FILLER_TRAIL_BPS = 20;
const FILLER_STOP_BPS = 60;
const FILLER_MAX_AGE = 45;

type Kind = 'trend' | 'filler';

interface Tranche {
  id: string;
  kind: Kind;
  qty: bigint;
  price: number; // fill price, price units (integer string -> float64)
  bar: number; // seq of the batch that reported the fill
  peak: number; // highest close seen since the fill
}

const closes: number[] = [];
let ema9: number | null = null;
let ema26: number | null = null;
const tranches: Tranche[] = [];
const pendingBuys = new Map<string, Kind>();
const pendingSells = new Map<string, string>(); // client id -> tranche id
let trades = 0;
let lastTrendBuy = -1_000_000;
let lastFillerBuy = -1_000_000;

function retBps(now: number, then: number): number {
  return ((now - then) / then) * 10_000;
}

function exitNow(t: Tranche, c: number, seq: number): boolean {
  const cfg =
    t.kind === 'trend'
      ? { trail: TREND_TRAIL_BPS, stop: TREND_STOP_BPS, age: TREND_MAX_AGE }
      : { trail: FILLER_TRAIL_BPS, stop: FILLER_STOP_BPS, age: FILLER_MAX_AGE };
  if (seq - t.bar >= cfg.age) return true;
  if (c <= t.price * (1 - cfg.stop / 10_000)) return true;
  if (c <= t.peak * (1 - cfg.trail / 10_000)) return true;
  return false;
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    // --- match the fills of the orders decided on the previous batch ---
    for (const fill of batch.fills) {
      if (fill.symbol !== SYMBOL) continue;
      if (fill.status === 'filled') trades += 1;
      if (fill.side === 'buy') {
        const kind = pendingBuys.get(fill.client_id);
        pendingBuys.delete(fill.client_id);
        if (fill.status === 'filled' && kind !== undefined) {
          const price = Number(fill.price);
          tranches.push({
            id: fill.client_id,
            kind,
            qty: BigInt(fill.qty),
            price,
            bar: state.seq,
            peak: price,
          });
        }
      } else {
        const trancheId = pendingSells.get(fill.client_id);
        pendingSells.delete(fill.client_id);
        if (fill.status === 'filled' && trancheId !== undefined) {
          const at = tranches.findIndex((t) => t.id === trancheId);
          if (at >= 0) tranches.splice(at, 1);
        }
      }
    }

    // --- fold this batch's bar into the indicators ----------------------
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const c = Number(bar.c);
    closes.push(c);
    if (ema9 === null || ema26 === null) {
      ema9 = c;
      ema26 = c;
    } else {
      ema9 = c * (2 / 10) + ema9 * (8 / 10);
      ema26 = c * (2 / 27) + ema26 * (25 / 27);
    }

    const rel = state.seq - state.warmupBars; // bars since the scored window opened
    if (state.warmingUp) return [];

    // --- equity / peak bookkeeping --------------------------------------
    for (const t of tranches) if (c > t.peak) t.peak = c;

    const orders: (BuyInput | SellInput)[] = [];
    let orderNo = 0;

    // --- exits first -----------------------------------------------------
    // Sells go before buys in the reply on purpose: fills at one open
    // walk the pool in reply order, so a sell first drains USDC and the
    // buy that follows at the same open meets a cheaper pool, while a
    // buy first would make the sell that follows pay more.
    for (const t of [...tranches]) {
      if (!exitNow(t, c, state.seq)) continue;
      const clientId = `s${state.seq}i${orderNo++}`;
      pendingSells.set(clientId, t.id);
      orders.push({ side: 'sell', symbol: SYMBOL, qty: t.qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: clientId });
    }

    // --- entries ----------------------------------------------------------
    let cashLeft = state.cash;
    const nTrend = tranches.filter((t) => t.kind === 'trend').length;
    const nFiller = tranches.filter((t) => t.kind === 'filler').length;

    if (nTrend < TREND_MAX && rel - lastTrendBuy >= TREND_COOL_BARS && closes.length > 5) {
      const pulse = retBps(c, closes[closes.length - 6]);
      const run60 = closes.length >= 61 ? retBps(c, closes[closes.length - 61]) : -1_000_000;
      if (pulse >= TREND_PULSE_BPS && ema9 !== null && ema26 !== null && ema9 >= ema26 && run60 < TREND_MAX_RUN_BPS) {
        if (cashLeft >= TREND_SIZE) {
          const clientId = `t${state.seq}`;
          pendingBuys.set(clientId, 'trend');
          orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: TREND_SIZE, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: clientId });
          cashLeft -= TREND_SIZE;
          lastTrendBuy = rel;
        }
      }
    }

    const behindPace = rel >= FILLER_MIN_BAR && trades * FILLER_PACE_BARS < rel;
    if (behindPace && nFiller < FILLER_MAX && rel - lastFillerBuy >= FILLER_COOL_BARS && closes.length > 3) {
      const pulse = retBps(c, closes[closes.length - 4]);
      if (pulse >= FILLER_PULSE_BPS) {
        if (cashLeft >= FILLER_SIZE) {
          const clientId = `f${state.seq}`;
          pendingBuys.set(clientId, 'filler');
          orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: FILLER_SIZE, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: clientId });
          cashLeft -= FILLER_SIZE;
          lastFillerBuy = rel;
        }
      }
    }

    return orders;
  },
});
