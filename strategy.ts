import type { BotState, Batch, OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000n;
const MAX_OPEN = 5;
// Dev grade (grade-local, process): +0.0933 SOL, 94 fills, 26 mints, DD 1.47%,
// beating hold-cash 0.000 and equal-weight -0.0193; prior exits graded -0.1224 SOL.
// Tighter stop/trail/partial harvests winners earlier and cuts losers sooner.
const STOP = 0.9;
const TRAIL_ARM = 1.1;
const TRAIL_GIVEBACK = 0.95;
const PARTIAL_AT = 1.15;
const TIME_STOP_SLOTS = 1200;
const MAX_ADDS = 3; // adds help: no-adds -0.163 SOL vs 3-adds -0.122 SOL on dev window

interface Track {
  entrySlot: number;
  peakRatio: number;
  partialDone: boolean;
  adds: number;
  lastAddRatio: number;
}

const tracks = new Map<string, Track>();
const finished = new Set<string>();

function priceRatio(state: BotState, mint: string): number | null {
  const curve = state.curves.get(mint);
  const pos = state.positions.get(mint);
  if (!curve || !pos || pos.token_amount === 0n || pos.cost_lamports === 0n) return null;
  if (curve.virtual_token_reserves === 0n) return null;
  const spot = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
  const avgCost = Number(pos.cost_lamports) / Number(pos.token_amount);
  if (!(spot > 0) || !(avgCost > 0)) return null;
  return spot / avgCost;
}

function buySize(state: BotState, mint: string, wantSol: number): bigint | null {
  const curve = state.curves.get(mint);
  if (!curve) return null;
  const capByReserve = (curve.real_quote_reserves * 9n) / 1000n; // 0.9% < 1% cap
  let size = BigInt(Math.floor(wantSol * 1e9));
  if (size > capByReserve) size = capByReserve;
  const free = state.cash;
  const reserveCash = SOL / 2n;
  if (size > free - reserveCash) size = free - reserveCash;
  if (size < SOL / 50n) return null; // keep round-trips >= 0.02 SOL
  return size;
}

export function onBatch(state: BotState, _batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];
  const slot = state.slot;

  // exits first
  for (const [mint, pos] of state.positions) {
    const curve = state.curves.get(mint);
    if (!curve || curve.complete) continue;
    let t = tracks.get(mint);
    if (!t) {
      t = { entrySlot: slot, peakRatio: 1, partialDone: false, adds: 0, lastAddRatio: 1 };
      tracks.set(mint, t);
    }
    const ratio = priceRatio(state, mint);
    if (ratio === null) continue;
    if (ratio > t.peakRatio) t.peakRatio = ratio;
    const realSol = Number(curve.real_quote_reserves) / 1e9;
    const sellAll = (why: string) => {
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 1500 });
      finished.add(mint);
      tracks.delete(mint);
      void why;
    };
    if (realSol >= 72) { sellAll('pre-grad harvest'); continue; }
    if (ratio <= STOP) { sellAll('stop'); continue; }
    if (t.peakRatio >= TRAIL_ARM && ratio <= t.peakRatio * TRAIL_GIVEBACK) { sellAll('trail'); continue; }
    if (slot - t.entrySlot >= TIME_STOP_SLOTS) { sellAll('time'); continue; }
    if (!t.partialDone && ratio >= PARTIAL_AT) {
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount / 2n, max_slippage_bps: 1500 });
      t.partialDone = true;
      continue;
    }
    // pyramid add only into strength with deep real reserve
    if (t.adds < MAX_ADDS && realSol >= 15 && ratio >= t.lastAddRatio * 1.25) {
      const size = buySize(state, mint, 0.06);
      if (size) {
        orders.push({ side: 'buy', mint, quote_lamports: size, max_slippage_bps: 1200 });
        t.adds += 1;
        t.lastAddRatio = ratio;
      }
    }
  }

  // entries: clean young launches with real money already in
  let open = state.positions.size;
  const candidates: { mint: string; real: number; trades: number }[] = [];
  for (const [mint, curve] of state.curves) {
    if (curve.complete || finished.has(mint) || state.positions.has(mint)) continue;
    if (curve.created_slot === null) continue;
    const age = slot - curve.created_slot;
    if (age < 6 || age > 30) continue;
    if (curve.trades < 12) continue;
    const realSol = Number(curve.real_quote_reserves) / 1e9;
    if (realSol < 30 || realSol > 60) continue;
    candidates.push({ mint, real: realSol, trades: curve.trades });
  }
  candidates.sort((a, b) => b.trades - a.trades || b.real - a.real);
  for (const c of candidates) {
    if (open >= MAX_OPEN) break;
    if (orders.length >= 8) break;
    const size = buySize(state, c.mint, 0.08);
    if (!size) continue;
    orders.push({ side: 'buy', mint: c.mint, quote_lamports: size, max_slippage_bps: 1200 });
    tracks.set(c.mint, { entrySlot: slot, peakRatio: 1, partialDone: false, adds: 0, lastAddRatio: 1 });
    open += 1;
  }
  return orders;
}
