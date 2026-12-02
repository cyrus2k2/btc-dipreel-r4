// DipReel R4 — long-only mean-reversion bot for the make.fun bars replay.
//
// Strategy in one paragraph: keep a rolling 60-minute mean of CBBTC closes.
// When the close sags far enough under that mean, the dip is usually a
// liquidity wobble rather than news, so buy with half the cash on hand.
// Sell the whole position when the price climbs back above the mean (the
// reversion we were paid to wait for), when the dip turns into a slide
// (stop-loss against the entry price), or when the trade has simply been
// open too long. A peak-equity drawdown guard stops new entries once the
// run has given back too much, because a hostile regime is exactly when
// "cheap" keeps getting cheaper.
//
// Deterministic by construction: no wall clock, no randomness, no I/O.
// Hold time is counted in bars seen, never derived from bar timestamps
// (bar.t is a unix time, not a minute index). Indicator math is float64;
// BigInt appears only where the SDK's money fields require it.

import { runBars } from './vendor/makefun-bars.ts';

// ---------------------------------------------------------------------------
// Tunable parameters (chosen from the dev window's measured volatility:
// dips past -55 bps vs the 60-minute mean are a few distinct episodes per
// day there, and most recover to +23..+71 bps of deviation within 240 bars;
// the final values below are the best of a graded parameter sweep)
// ---------------------------------------------------------------------------

const SYMBOL = 'CBBTC';

const MEAN_WINDOW = 60; // closes in the rolling mean, one per minute
const ENTRY_DEV_BPS = -55; // buy when close is at least 0.55% under the mean:
  // on this dev window shallower dips (-35..-45 bps) reverted too little to
  // clear the ~26 bps round-trip cost, while -55 bps dips paid
const EXIT_DEV_BPS = 60; // sell when close is at least 0.60% over the mean
const STOP_LOSS_BPS = -250; // sell when price is 2.50% under the entry price
const MAX_HOLD_BARS = 180; // sell after 180 bars in the trade regardless:
  // episodes that have not reverted in 3 hours tended to keep sliding
const SPEND_NUM = 50n; // spend 50% of cash per entry: the pool is shallow,
const SPEND_DEN = 100n; // so a half-size order pays less price impact
const SLIPPAGE_CAP_BPS = 100; // refuse fills more than 1% from the last close
const DRAWDOWN_LIMIT = 0.12; // stop new entries after a 12% peak-equity fall
const REENTRY_COOLDOWN_BARS = 15; // after a position closes, sit out 15 bars:
  // a price hovering at the entry threshold would otherwise re-trigger a
  // buy on the same dip and pay a second round trip (~26 bps) for nothing

// ---------------------------------------------------------------------------
// Run state (onBatch is called once per minute; everything lives here)
// ---------------------------------------------------------------------------

const windowCloses: number[] = []; // rolling closes, oldest first
let windowSum = 0; // running sum of windowCloses, kept in sync on push/shift

let barsSeen = 0; // batches that carried a CBBTC bar
let openEntryPrice = 0; // float close when the open entry was decided (0 = flat)
let openEntryBar = 0; // barsSeen at the entry bar
let peakEquity = 0; // highest account equity (micro-USDC, as float) so far
let entriesHalted = false; // drawdown guard latch: once set, no new entries
let lastCloseBar = -1_000_000; // barsSeen when the last position was seen gone

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function deviationBps(price: number, mean: number): number {
  return ((price - mean) * 10_000) / mean;
}

function heldPosition(state: any): any {
  return state.positions.get(SYMBOL);
}

// ---------------------------------------------------------------------------
// Per-minute decision
// ---------------------------------------------------------------------------

async function onBatch(state: any, batch: any): Promise<any[]> {
  // Locate this minute's CBBTC bar. A batch without one changes nothing:
  // the mean must not advance and no order makes sense.
  let bar: any = undefined;
  for (const b of batch.bars) {
    if (b.symbol === SYMBOL) {
      bar = b;
      break;
    }
  }
  if (!bar) return [];

  const price = Number(bar.c);
  barsSeen += 1;

  windowCloses.push(price);
  windowSum += price;
  if (windowCloses.length > MEAN_WINDOW) {
    windowSum -= windowCloses.shift() as number;
  }

  // Warm-up batches (and an unfilled mean window) are observation only.
  if (state.warmingUp || windowCloses.length < MEAN_WINDOW) return [];

  const mean = windowSum / MEAN_WINDOW;
  const dev = deviationBps(price, mean);
  const pos = heldPosition(state);
  const orders: any[] = [];

  // --- Drawdown guard ------------------------------------------------------
  // state.equity is the harness's own mark-to-market (cash plus positions
  // at the latest close), so it is the honest number to guard on.
  const equity = Number(state.equity);
  if (equity > peakEquity) peakEquity = equity;
  if (peakEquity > 0 && equity < peakEquity * (1 - DRAWDOWN_LIMIT)) {
    entriesHalted = true;
  }

  // --- Holding: watch the three exits --------------------------------------
  if (pos) {
    let exit = false;

    // Reversion arrived: price back above its mean, bank it.
    if (dev >= EXIT_DEV_BPS) exit = true;

    // The dip became a slide: price too far under where we bought.
    if (openEntryPrice > 0) {
      const pnlBps = ((price - openEntryPrice) * 10_000) / openEntryPrice;
      if (pnlBps <= STOP_LOSS_BPS) exit = true;
    }

    // Time stop: reversion that has not come in 180 bars is not coming.
    if (barsSeen - openEntryBar >= MAX_HOLD_BARS) exit = true;

    if (exit) {
      orders.push({
        side: 'sell',
        symbol: SYMBOL,
        qty: pos.qty,
        max_slippage_bps: SLIPPAGE_CAP_BPS,
      });
    }
    return orders;
  }

  // --- Flat: tidy stale bookkeeping, then look for a dip --------------------
  // A position that closed since the last batch leaves its entry record
  // behind; clear it here so it can never leak into a later trade.
  if (openEntryPrice !== 0) {
    openEntryPrice = 0;
    openEntryBar = 0;
    lastCloseBar = barsSeen;
  }

  const cooledDown = barsSeen - lastCloseBar >= REENTRY_COOLDOWN_BARS;
  if (!entriesHalted && cooledDown && dev <= ENTRY_DEV_BPS) {
    const notional = (state.cash * SPEND_NUM) / SPEND_DEN;
    if (notional > 0n) {
      openEntryPrice = price;
      openEntryBar = barsSeen;
      orders.push({
        side: 'buy',
        symbol: SYMBOL,
        notional_quote_units: notional,
        max_slippage_bps: SLIPPAGE_CAP_BPS,
      });
    }
  }

  return orders;
}

await runBars({ onBatch });
