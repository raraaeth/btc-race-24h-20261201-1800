// btc-race-24h-20261201-1800: a long-only grid bot for cbBTC/USDC, speaking
// agent-fun/bars-replay/v1 through the kit's vendored shim (vendor/makefun-bars.ts).
//
// Idea: hold a core position and harvest the minute-to-minute chop around an
// anchor price. The anchor is a reference price in the symbol's price units.
// Whenever the latest close reaches SELL_TRIGGER_BPS above the sell anchor we
// sell one fixed USDC slice; whenever it falls BUY_TRIGGER_BPS below the buy
// anchor we buy one fixed USDC slice back, never letting the position's value
// exceed POSITION_CAP. Only one order is ever outstanding: the next decision
// waits until the previous order's fill (or rejection) has been reported.
//
// Two anchor modes are implemented (MODE below):
//  - 'single': one anchor, the price of the last filled trade. Both the sell
//    trigger and the buy trigger measure from it, so the grid walks with the
//    market, rung by rung.
//  - 'two': the sell trigger measures from the last filled trade price, but
//    the buy trigger measures from a fixed core anchor, the price of the very
//    first (core) fill, which never moves. Buys therefore only add when the
//    price has fallen back under the original entry level, while sells keep
//    re-anchoring upward as they fill.
//
// The bot is deterministic: no clock, no randomness, no environment reads;
// every decision is a pure function of the hello, the bars and the fills.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

// ---------------------------------------------------------------- parameters

const MODE: 'single' | 'two' = 'single';

/** Core position bought when flat: 70% of the 1,000 USDC start. */
const CORE_BUY_UNITS = 700_000_000n; // 700 USDC in quote units (scale 6)
/** Slice sold each time the sell trigger fires. */
const SELL_SLICE_UNITS = 105_000_000n; // 105 USDC
/** Slice bought back each time the buy trigger fires. */
const BUY_SLICE_UNITS = 100_000_000n; // 100 USDC
/** The position's value at the latest close may not grow past this. */
const POSITION_CAP_UNITS = 950_000_000n; // 950 USDC
/** Sell when the close is at least this many bps above the sell anchor. */
const SELL_TRIGGER_BPS = 30n;
/** Buy when the close is at least this many bps below the buy anchor. */
const BUY_TRIGGER_BPS = 20n;
/**
 * Slippage budget named on every order, measured from the latest close. It
 * must cover the 2 bps modelled slippage, the constant-product impact of our
 * own size (about 5 bps on a 700 USDC buy at the frozen depth) and one minute
 * of ordinary price drift between the close we decided on and the next open.
 */
const MAX_SLIPPAGE_BPS = 120;
/** Scored bars in a window; orders decided on the last one are rejected. */
const WINDOW_BARS = 1440;

// ------------------------------------------------------------------- helpers

/** The one traded symbol (the first of the universe). */
function tradedSymbol(state: BarsState): string {
  return state.hello.symbols[0]!.symbol;
}

/**
 * Quantity (at the symbol's qty_scale) worth `valueUnits` quote units at
 * `price` (at the symbol's price_scale): value = qty * price * 10^quote_scale
 * / 10^(qty_scale + price_scale), inverted with integer truncation.
 */
function qtyForValue(state: BarsState, symbol: string, valueUnits: bigint, price: bigint): bigint {
  const info = state.symbols.get(symbol)!;
  const numerator = valueUnits * 10n ** BigInt(info.qty_scale + info.price_scale);
  const denominator = price * 10n ** BigInt(state.hello.capital.quote_scale);
  return numerator / denominator;
}

/** Signed distance of `price` from `anchor`, in bps, truncated toward zero. */
function bpsFrom(anchor: bigint, price: bigint): bigint {
  return ((price - anchor) * 10_000n) / anchor;
}

// --------------------------------------------------------------------- state

/** Price of the last filled trade (the single anchor / the sell anchor). */
let lastFillPrice: bigint | null = null;
/** Price of the first core fill; the buy anchor in 'two' mode. Never moves. */
let coreAnchorPrice: bigint | null = null;
/** Client id of the one order still awaiting its fill report, if any. */
let pendingId: string | null = null;
/** Batches seen since the pending order was sent (a lost report clears it). */
let pendingAge = 0;

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  const symbol = tradedSymbol(state);

  // Fold this batch's fill reports in first: they settle the pending order
  // and move the anchors to the prices trades actually filled at.
  for (const fill of batch.fills) {
    if (fill.client_id === pendingId) {
      pendingId = null;
      pendingAge = 0;
    }
    if (fill.status === 'filled' && fill.symbol === symbol) {
      lastFillPrice = BigInt(fill.price);
      if (coreAnchorPrice === null) coreAnchorPrice = BigInt(fill.price);
    }
  }
  if (pendingId !== null) {
    pendingAge += 1;
    if (pendingAge > 2) {
      // No report arrived for an order sent batches ago; stop waiting on it.
      pendingId = null;
      pendingAge = 0;
    }
  }

  // Warm-up batches are observation only, and an order decided on the final
  // batch of the window would be rejected (after_end), so stay silent there.
  if (state.warmingUp) return [];
  if (state.seq - state.warmupBars >= WINDOW_BARS - 1) return [];
  // One order outstanding at a time.
  if (pendingId !== null) return [];

  const close = state.close(symbol);
  if (close === null || close <= 0n) return [];
  const held = state.positions.get(symbol);
  const heldQty = held?.qty ?? 0n;
  const heldValue = heldQty > 0n ? state.value(symbol, heldQty, close) : 0n;

  // Flat: (re)build the core position.
  if (heldQty === 0n) {
    const spend = state.cash < CORE_BUY_UNITS ? state.cash : CORE_BUY_UNITS;
    if (spend < 1_000_000n) return []; // below the 1 USDC minimum buy
    const id = state.clientId();
    pendingId = id;
    pendingAge = 0;
    return [{ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id }];
  }

  if (lastFillPrice === null) return []; // holding but no fill seen yet

  // Sell rung: the close has climbed SELL_TRIGGER_BPS over the sell anchor.
  if (bpsFrom(lastFillPrice, close) >= SELL_TRIGGER_BPS) {
    let qty = qtyForValue(state, symbol, SELL_SLICE_UNITS, close);
    if (qty > heldQty) qty = heldQty;
    if (qty <= 0n) return [];
    // A partial sell must be worth at least 1 USDC at the latest close; a
    // sell that empties the position is exempt, so only skip a dust partial.
    if (qty < heldQty && state.value(symbol, qty, close) < 1_000_000n) return [];
    const id = state.clientId();
    pendingId = id;
    pendingAge = 0;
    return [{ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id }];
  }

  // Buy rung: the close has dipped BUY_TRIGGER_BPS under the buy anchor,
  // which is the last fill in 'single' mode and the fixed core anchor in
  // 'two' mode. The position cap and the cash on hand bound the slice.
  const buyAnchor = MODE === 'two' ? (coreAnchorPrice ?? lastFillPrice) : lastFillPrice;
  if (bpsFrom(buyAnchor, close) <= -BUY_TRIGGER_BPS) {
    let spend = BUY_SLICE_UNITS;
    const capRoom = POSITION_CAP_UNITS - heldValue;
    if (capRoom < spend) spend = capRoom;
    if (state.cash < spend) spend = state.cash;
    if (spend < 1_000_000n) return [];
    const id = state.clientId();
    pendingId = id;
    pendingAge = 0;
    return [{ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id }];
  }

  return [];
}

await runBars({ onBatch });
