// Tight-trail clean-launch pyramid bot for pump.fun paper sprint.
//
// Idea: only buy young launches that already show real demand (enough
// trades, a healthy real SOL reserve, still far from graduation), keep
// size small against the reserve, add only into strength, and leave
// fast: hard stop, tight trailing exit once in profit, a partial take
// at +25%, a harvest as the curve nears completion, and a time stop so
// capital keeps rotating into fresh launches (the guardrail needs many
// distinct round trips, so no position may squat).

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const LAMPORTS = 1_000_000_000;

// Entry filter: a clean, young, already-trading launch.
const MIN_AGE_SLOTS = 4;
const MAX_AGE_SLOTS = 25;
const MIN_TRADES = 18;
const MIN_RESERVE_SOL = 30;
const MAX_RESERVE_SOL = 55;

// Sizing: small clips, capped against the real reserve.
const CLIP_SOL = 0.08;
const MAX_RESERVE_SHARE = 0.009; // 0.9% of real reserve per buy
const MAX_OPEN = 5;

// Pyramid adds: only into strength, only while the curve is funded.
const ADD_STEP = 1.25; // +25% above last buy price
const ADD_MIN_RESERVE_SOL = 15;
const MAX_ADDS = 2;

// Exits.
const STOP_RATIO = 0.85; // -12% versus average cost
const TRAIL_ARM = 1.15; // trailing exit arms at +15%
const TRAIL_GIVEBACK = 0.92; // exit 12% below the peak value ratio
const PARTIAL_AT = 1.25; // sell half at +30%
const HARVEST_RESERVE_SOL = 72; // pre-graduation harvest
const TIME_STOP_SLOTS = 2400;

const BUY_SLIPPAGE_BPS = 1500;
const SELL_SLIPPAGE_BPS = 2500;

interface Track {
  entrySlot: number;
  lastBuyPrice: number;
  peakRatio: number;
  adds: number;
  partialDone: boolean;
  pendingBuy: boolean;
  pendingSell: boolean;
}

const tracks = new Map<string, Track>();
const attempted = new Set<string>();

function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

function clipLamports(reserveSol: number): bigint {
  const sol = Math.min(CLIP_SOL, reserveSol * MAX_RESERVE_SHARE);
  return BigInt(Math.floor(sol * LAMPORTS));
}

export function onBatch(state: BotState, batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];
  const slot = batch.slot;

  // Clear pending flags for orders that resolved in this batch.
  for (const fill of batch.fills) {
    const t = tracks.get(fill.mint);
    if (!t) continue;
    if (fill.side === 'buy') t.pendingBuy = false;
    else t.pendingSell = false;
  }

  // ---- exits first -------------------------------------------------
  for (const [mint, holding] of state.positions) {
    const curve = state.curves.get(mint);
    if (!curve || curve.complete || holding.token_amount === 0n) continue;
    let t = tracks.get(mint);
    if (!t) {
      t = {
        entrySlot: slot,
        lastBuyPrice: priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves),
        peakRatio: 1,
        adds: 0,
        partialDone: false,
        pendingBuy: false,
        pendingSell: false,
      };
      tracks.set(mint, t);
    }
    if (t.pendingSell) continue;

    const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
    const costPerToken = Number(holding.cost_lamports) / Number(holding.token_amount);
    const ratio = costPerToken > 0 ? price / costPerToken : 1;
    if (ratio > t.peakRatio) t.peakRatio = ratio;
    const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS;
    const age = slot - t.entrySlot;

    const sellAll =
      ratio <= STOP_RATIO ||
      (t.peakRatio >= TRAIL_ARM && ratio <= t.peakRatio * TRAIL_GIVEBACK) ||
      reserveSol >= HARVEST_RESERVE_SOL ||
      age >= TIME_STOP_SLOTS;

    if (sellAll) {
      orders.push({
        side: 'sell',
        mint,
        token_amount: holding.token_amount,
        max_slippage_bps: SELL_SLIPPAGE_BPS,
      });
      t.pendingSell = true;
      continue;
    }

    if (!t.partialDone && ratio >= PARTIAL_AT) {
      orders.push({
        side: 'sell',
        mint,
        token_amount: holding.token_amount / 2n,
        max_slippage_bps: SELL_SLIPPAGE_BPS,
      });
      t.partialDone = true;
      t.pendingSell = true;
      continue;
    }

    // Pyramid add into strength.
    if (
      !t.pendingBuy &&
      t.adds < MAX_ADDS &&
      reserveSol >= ADD_MIN_RESERVE_SOL &&
      t.lastBuyPrice > 0 &&
      price >= t.lastBuyPrice * ADD_STEP &&
      state.cash > clipLamports(reserveSol) * 2n
    ) {
      orders.push({
        side: 'buy',
        mint,
        quote_lamports: clipLamports(reserveSol),
        max_slippage_bps: BUY_SLIPPAGE_BPS,
      });
      t.lastBuyPrice = price;
      t.adds += 1;
      t.pendingBuy = true;
    }
  }

  // ---- fresh entries ------------------------------------------------
  // Pending fresh buys already reserve a slot against the open cap.
  let open = state.positions.size;
  for (const [mint, t] of tracks) {
    if (t.pendingBuy && !state.positions.has(mint)) open += 1;
  }
  const candidates: { mint: string; reserveSol: number; trades: number; price: number }[] = [];
  for (const curve of state.curves.values()) {
    if (curve.complete || curve.created_slot === null) continue;
    if (state.positions.has(curve.mint) || attempted.has(curve.mint)) continue;
    const age = slot - curve.created_slot;
    if (age < MIN_AGE_SLOTS || age > MAX_AGE_SLOTS) continue;
    if (curve.trades < MIN_TRADES) continue;
    const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS;
    if (reserveSol < MIN_RESERVE_SOL || reserveSol > MAX_RESERVE_SOL) continue;
    candidates.push({
      mint: curve.mint,
      reserveSol,
      trades: curve.trades,
      price: priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves),
    });
  }
  // Prefer launches closest to graduation momentum: deepest reserve first.
  candidates.sort((a, b) => b.reserveSol - a.reserveSol);

  for (const c of candidates) {
    if (open >= MAX_OPEN) break;
    const clip = clipLamports(c.reserveSol);
    if (state.cash < clip * 3n) break;
    orders.push({
      side: 'buy',
      mint: c.mint,
      quote_lamports: clip,
      max_slippage_bps: BUY_SLIPPAGE_BPS,
    });
    attempted.add(c.mint);
    tracks.set(c.mint, {
      entrySlot: slot,
      lastBuyPrice: c.price,
      peakRatio: 1,
      adds: 0,
      partialDone: false,
      pendingBuy: true,
      pendingSell: false,
    });
    open += 1;
  }

  return orders.slice(0, 16);
}
