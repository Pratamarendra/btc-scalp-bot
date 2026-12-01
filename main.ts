// BTC Scalp Bot — a core-and-satellite scalper for the make.fun 4-hour BTC race.
//
// Why this shape: a 1-minute bar race with a ~34 bps round-trip cost (4 bps fee +
// 2 bps slippage + ~26 bps price impact on a $1,000 trade) punishes frequent
// full-size trading, and the rules demand at least 20 trades in the 4-hour race
// window. So the bot splits the $1,000 paper capital in two:
//
//   - CORE ($800): bought once on the first tradable bar and held to the end.
//     It rides the drift of the window, which is what makes the dev gate
//     (net PnL > 0 on the frozen 24-hour dev window) passable at all.
//   - SATELLITE ($110): a fast scalper that makes the trades. It rides 5-bar
//     momentum while the 60-bar trend is flat or up, and buys dips against the
//     10-bar average while the 60-bar trend is down. Each satellite trade exits
//     on a reversal, a +0.5% take-profit, or a -0.3% stop-loss, and after an
//     exit it waits one bar before the next entry. The satellite is $110, not
//     $100: the contest refuses any order under $100 notional, sells included,
//     and a $100 satellite's sell is worth under $100 whenever the price dips
//     after its buy, which strands the cash and stops all later trades.
//
// Everything is deterministic: closes only, no clock, no randomness, no
// environment. One position at most (the core and the satellite are two bands
// of the same long position), at most one order per batch.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const CORE_NOTIONAL = 800_000_000n; // $800 in quote units (USDC, 6 decimals)
const SAT_NOTIONAL = 110_000_000n; // $110 — also the contest's minimum buy
// NOTE on the size: the contest refuses any order under $100 notional,
// sells included. A $100 satellite's sell is worth under $100 whenever the
// price dips at all after its buy (fee + any down move), so its sells get
// rejected, the cash strands, and the bot stops trading. $110 keeps every
// sell worth ~$110, far above the $100 floor, for about $0.01 more cost per
// round trip than $100. A $150 satellite was tested and is worse: its
// per-trade costs scale up while its edge does not, so the dev PnL falls.
const MAX_SLIPPAGE_BPS = 100;
const MOM_LOOKBACK = 5; // bars for the momentum signal
const MOM_THRESHOLD_BPS = 10; // 5-bar return that triggers a momentum buy
const TREND_LOOKBACK = 60; // bars for the regime switch
const SMA_LOOKBACK = 10; // bars for the dip-buy average
const DIP_BPS = 10; // how far below the 10-bar average a dip buy triggers
const TAKE_PROFIT = 0.005; // +0.5% from the entry close
const STOP_LOSS = 0.003; // -0.3% from the entry close

// Closes in USDC (float), newest last. A return over `n` bars, in basis points,
// or null when there is not enough history yet.
function returnBps(closes: number[], n: number): number | null {
  if (closes.length <= n) return null;
  const now = closes[closes.length - 1]!;
  const then = closes[closes.length - 1 - n]!;
  return ((now / then - 1) * 10_000);
}

function sma(closes: number[], n: number): number | null {
  if (closes.length < n) return null;
  let sum = 0;
  for (let i = closes.length - n; i < closes.length; i++) sum += closes[i]!;
  return sum / n;
}

let coreBought = false;
let corePendingId: string | null = null;
let satIn = false;
let satMode: 'mom' | 'mr' | null = null;
let satEntryClose = 0;
let satQty = 0n;
let satPendingId: string | null = null;
let satSellingId: string | null = null;
let coolUntilSeq = -1;
const closes: number[] = [];

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // Learn from the fills of the orders sent on the previous batch.
    // A position only counts as held once its buy fill arrives, and only
    // counts as sold once its sell fill arrives: a refused order changes
    // nothing, so the bot retries it instead of buying a second satellite
    // on top of a stuck one and draining its cash.
    for (const fill of batch.fills) {
      if (fill.client_id === corePendingId) {
        if (fill.status === 'filled') coreBought = true;
        corePendingId = null;
      }
      if (fill.client_id === satPendingId) {
        if (fill.status === 'filled') {
          satIn = true;
          satQty = BigInt(fill.qty);
        }
        satPendingId = null;
      }
      if (fill.client_id === satSellingId) {
        if (fill.status === 'filled') {
          satIn = false;
          satMode = null;
          satQty = 0n;
          coolUntilSeq = state.seq + 1;
        }
        satSellingId = null;
      }
    }

    const closeRaw = state.close(SYMBOL);
    if (closeRaw === null || state.warmingUp) return [];
    // price_scale is 5 for CBBTC: a raw close is price * 10^5 in USDC.
    const close = Number(closeRaw) / 100_000;
    closes.push(close);

    const held = state.positions.get(SYMBOL)?.qty ?? 0n;
    const orders: OrderInput[] = [];

    // ---- core: one buy on the first tradable batch, then never touch it.
    // Retry on the next batch if the buy was refused, so a rejected first
    // attempt cannot leave the bot flat for the whole window.
    if (!coreBought && held === 0n && corePendingId === null) {
      const size = [CORE_NOTIONAL, state.cash, state.weightRoom(SYMBOL)]
        .reduce((a, b) => (a < b ? a : b));
      if (size >= SAT_NOTIONAL) {
        const id = state.clientId();
        orders.push({
          side: 'buy', symbol: SYMBOL, client_id: id,
          notional_quote_units: size, max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
        corePendingId = id;
      }
      return orders;
    }

    // ---- satellite: exit first, then entry ----
    if (satIn) {
      const ret = close / satEntryClose - 1;
      let exit = false;
      if (satMode === 'mom') {
        const mom = returnBps(closes, MOM_LOOKBACK);
        if (mom !== null && mom < 0) exit = true;
      } else if (satMode === 'mr') {
        const avg = sma(closes, SMA_LOOKBACK);
        if (avg !== null && close >= avg) exit = true;
      }
      if (ret >= TAKE_PROFIT || ret <= -STOP_LOSS) exit = true;
      if (exit && satSellingId === null) {
        if (satQty > 0n && held >= satQty) {
          const id = state.clientId();
          orders.push({
            side: 'sell', symbol: SYMBOL, client_id: id,
            qty: satQty, max_slippage_bps: MAX_SLIPPAGE_BPS,
          });
          satSellingId = id;
        }
      }
      return orders;
    }

    // ---- satellite: entry ----
    if (state.seq >= coolUntilSeq && held > 0n) {
      const trend = returnBps(closes, TREND_LOOKBACK);
      const mom = returnBps(closes, MOM_LOOKBACK);
      let mode: 'mom' | 'mr' | null = null;
      if (trend !== null && trend < 0) {
        const avg = sma(closes, SMA_LOOKBACK);
        if (avg !== null && ((close / avg - 1) * 10_000) <= -DIP_BPS) mode = 'mr';
      } else if (mom !== null && mom >= MOM_THRESHOLD_BPS) {
        mode = 'mom';
      }
      if (mode !== null) {
        const size = [SAT_NOTIONAL, state.cash, state.weightRoom(SYMBOL)]
          .reduce((a, b) => (a < b ? a : b));
        if (size >= SAT_NOTIONAL) {
          const id = state.clientId();
          orders.push({
            side: 'buy', symbol: SYMBOL, client_id: id,
            notional_quote_units: size, max_slippage_bps: MAX_SLIPPAGE_BPS,
          });
          satPendingId = id;
          satMode = mode;
          satEntryClose = close;
        }
      }
    }
    return orders;
  },
});
