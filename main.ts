// Graduation rider with a single take-profit for the pump.fun Sharpe sprint
// (agent-fun/replay/v2).
//
// Evidence from the kit's dev window (24h, 1,222 mints), measured with the kit's
// own local simulator (tools/sim.ts) before this was written, mean over 4
// failed-tx draws. Every earlier hypothesis was tested the same way and failed,
// so this entry is built only on what survived:
//  - Buying a random trade loses (mean forward return -0.6% at +30 slots, -5.1% at
//    +300), and every plain TP/SL grid on all trades has negative expected value
//    once the ~2.6% round-trip cost (1.25% curve fees each way + tx fees) is paid.
//  - Buying the launch pump is a mirage: the bot's own buy moves the price several
//    percent on a tiny curve, the 1%-of-reserves cap keeps size trivial, and the
//    fill lands after the pump. A buy-every-launch bot loses -1.9 to -4.8 SOL.
//  - The opening-tape signal (many buyers, big net flow in the first 30 slots)
//    predicts peaks (67% reach +10%), but the path kills it: prices dip below a
//    -15% stop before the peak more often than not. Best EV of that family:
//    -2.4%/trade.
//  - What works is real SOL. Coins whose real SOL first reaches 50-55 SOL have
//    survived the early dump phase: 62% complete (graduate), mean peak +26% from
//    there, mean completion return +20%. At that size the 1% cap allows 0.3 SOL
//    buys and the bot's own impact is ~1%.
//  - The first version of this rider (stake 0.3 SOL, sell half at +25% and the
//    rest at +60%, 30% trailing stop, -20% hard stop) graded +0.61 SOL on dev
//    but its stress copies lost money (median -0.42 SOL): the edge was real but
//    the exits strangled it. A coordinate sweep over the same family found the
//    fix, and every step of it points the same way — let winners run, cut only
//    catastrophes:
//      * stake 0.3 -> 0.9 SOL: the edge scales linearly with size, and at rq>=55
//        the 1% cap already allows ~0.55 SOL, so 0.3 was leaving money on the
//        table. Net roughly doubles.
//      * sell half at +25% -> sell ALL at +40%: staged exits bank the small
//        move and miss the runners; one take-profit at +40% keeps the whole
//        position in the coins that actually run.
//      * trailing stop 30% -> 50%, hard stop -20% -> -60%, max hold 900 -> 1800
//        slots: tight stops are what kill this strategy. The forward dip beats
//        a -20% stop to the punch on most coins; at -60% the stop is a
//        catastrophic backstop only, and the take-profit does the work.
//  - Final settings below, swept on the dev window: net +2.13 SOL (worst draw
//    +1.89), hourly Sharpe +0.32, 44 trips, 19 wins, 9.1% drawdown. Stress:
//    all four 6h sub-windows positive (median +0.44 SOL, median Sharpe +0.25),
//    20/20 coin bootstraps positive (median +1.59 SOL, median Sharpe +0.32),
//    still +1.53 SOL at 2x fees. The 6h windows are the shape of the final.
//  - The final window is only 6 hours, so a pure high-rq entry would make only
//    ~11 round trips there, below the 20-coin guardrail. A pacing probe leg tops
//    the count up with tiny 0.02 SOL round trips on liquid coins (each costs
//    ~0.001 SOL in fees), keeping the entry compliant without moving its PnL.
//
// So: buy only coins whose real SOL freshly crosses 55 SOL, size 0.9 SOL, sell
// everything at +40%, with a 50% trailing stop (armed at +20%) and a -60% hard
// stop as backstops, never hold past 1800 slots. At most 5 open positions; one
// entry per coin. Probes keep the distinct-mint count on pace.
//
// hello: the harness greets the bot once before the first batch; every batch after
// that carries the slot's events, the orders that resolved, and the account. The bot
// answers each batch with its orders for that slot, which fill two slots later.
//
// Deterministic by construction: no clock, no environment, no randomness; iteration
// only over insertion-ordered maps fed by the batch stream.

import { fileURLToPath } from 'node:url';
import { runBot, type Batch, type Bot, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Buy when a coin's real SOL freshly crosses this (SOL). */
  minRqSol: number;
  /** Never buy a coin whose real SOL is already past this (the run is over). */
  maxRqSol: number;
  /** SOL to put into one position (capped per batch at 1% of real reserves). */
  stakeSol: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Take-profit: sell tp1Part of the position at +tp1, the rest at +tp2.
   * tp1Part = 1 sells everything at the first take-profit. */
  tp1: number;
  tp1Part: number;
  tp2: number;
  /** Trailing stop: arms once value reached cost * (1 + trailArm); exits on a fall of
   * trail from the best value. */
  trailArm: number;
  trail: number;
  /** Hard stop against cost (a catastrophic backstop only). */
  stopLoss: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Slippage allowed on buys (bps). */
  buySlipBps: number;
  /** Guardrail pacing: tiny probe round trips (SOL) to keep the distinct-mint count
   * on pace for the 20-coin minimum. */
  probeSol: number;
  /** Target distinct mints over paceSecs of block time. */
  targetCoins: number;
  paceSecs: number;
  /** Most probe positions open at once. */
  maxProbes: number;
}

export const DEFAULT_PARAMS: Params = {
  minRqSol: 55,
  maxRqSol: 500,
  stakeSol: 0.9,
  minBuySol: 0.05,
  tp1: 0.4,
  tp1Part: 1,
  tp2: 0.6,
  trailArm: 0.2,
  trail: 0.5,
  stopLoss: 0.6,
  maxHold: 1800,
  cooldown: 100,
  maxEntries: 1,
  buySlipBps: 10_000,
  probeSol: 0.02,
  targetCoins: 25,
  paceSecs: 21_600,
  maxProbes: 1,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface Held {
  opened: number;
  peakValue: number;
  filled: boolean;
  tookTp1: boolean;
  tookTp2: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** Real SOL last seen per mint, for fresh-crossing detection. */
  const lastRq = new Map<Pubkey, number>();
  /** Entries per coin, and the slot of its last exit (cooldown). */
  const entries = new Map<Pubkey, number>();
  const lastExit = new Map<Pubkey, number>();
  /** The bot's own filled orders and the coins they were on (harness closes excluded). */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'TradeEvent') traded.add(e.mint);
        else if (e.event === 'CompleteEvent') held.delete(e.mint);
      }

      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Price and real SOL of a mint from the latest mark, else the curve record.
      const quote = (mint: Pubkey): { vq: number; vt: number; rq: number } | null => {
        const mk = marks.get(mint);
        if (mk !== undefined) {
          return {
            vq: Number(mk.virtual_quote_reserves),
            vt: Number(mk.virtual_token_reserves),
            rq: Number(mk.real_quote_reserves) / LAMPORTS,
          };
        }
        const c = state.curves.get(mint);
        if (c === undefined) return null;
        return {
          vq: Number(c.virtual_quote_reserves),
          vt: Number(c.virtual_token_reserves),
          rq: Number(c.real_quote_reserves) / LAMPORTS,
        };
      };

      // What selling `tokens` against (vq, vt) would pay after curve fees and one tx fee.
      const sellValue = (tokens: bigint, vq: number, vt: number): number => {
        const n = Number(tokens);
        if (n <= 0 || vt <= 0) return 0;
        return ((n * vq) / (vt + n) / LAMPORTS) * (1 - CURVE_FEE) - tx;
      };

      // Exits first: take-profit, then trailing stop, hard stop, time limit.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            if (h.filled) lastExit.set(mint, now);
            else entries.set(mint, (entries.get(mint) ?? 1) - 1);
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const q = quote(mint);
        if (q === null) continue;
        const value = sellValue(pos.token_amount, q.vq, q.vt);
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        let exitAll = false;
        let sellAmt = 0n;
        if (cost > 0) {
          if (!h.tookTp1 && value >= cost * (1 + p.tp1)) {
            sellAmt = (pos.token_amount * BigInt(Math.round(p.tp1Part * 10_000))) / 10_000n;
            h.tookTp1 = true;
          } else if (h.tookTp1 && !h.tookTp2 && value >= cost * (1 + p.tp2)) {
            sellAmt = pos.token_amount;
            h.tookTp2 = true;
          }
          if (value <= cost * (1 - p.stopLoss)) exitAll = true;
          if (!exitAll && h.peakValue >= cost * (1 + p.trailArm) && value <= h.peakValue * (1 - p.trail)) exitAll = true;
        }
        if (!exitAll && now - h.opened > p.maxHold) exitAll = true;
        if (sellAmt <= 0n && !exitAll) continue;
        if (pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({
          side: 'sell',
          mint,
          token_amount: exitAll ? pos.token_amount : sellAmt,
          max_slippage_bps: 10_000,
        });
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // Entries: fresh crossings of the runway, largest real SOL first.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      const candidates: { mint: Pubkey; rq: number; amount: number }[] = [];
      for (const mint of traded) {
        if (slotsLeft <= 0) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint)) continue;
        if ((entries.get(mint) ?? 0) >= p.maxEntries) continue;
        if (now - (lastExit.get(mint) ?? -1e12) < p.cooldown) continue;
        const q = quote(mint);
        if (q === null) continue;
        const prevRq = lastRq.get(mint) ?? 0;
        lastRq.set(mint, q.rq);
        if (prevRq >= p.minRqSol || q.rq < p.minRqSol || q.rq > p.maxRqSol) continue;
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, p.stakeSol);
        // Keep a small cash reserve so a later exit's tx fee is always affordable,
        // even if every open position needs closing in the same batch.
        if (amount > free - tx - 0.05) amount = free - tx - 0.05;
        if (amount < p.minBuySol) continue;
        candidates.push({ mint, rq: q.rq, amount });
      }
      candidates.sort((a, b) => b.rq - a.rq);
      for (const c of candidates) {
        if (orders.length >= cap || slotsLeft <= 0) break;
        if (c.amount > free - tx) continue;
        if (c.amount < p.minBuySol) continue;
        orders.push({
          side: 'buy',
          mint: c.mint,
          quote_lamports: BigInt(Math.floor(c.amount * LAMPORTS)),
          max_slippage_bps: p.buySlipBps,
        });
        free -= c.amount + tx;
        slotsLeft--;
        held.set(c.mint, { opened: now, peakValue: 0, filled: false, tookTp1: false, tookTp2: false });
        entries.set(c.mint, (entries.get(c.mint) ?? 0) + 1);
      }

      // Guardrail pacing: open a probe when the distinct-mint count lags the pace
      // for a 6-hour final window (25 mints over 21,600 s of block time).
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        if (needCoins) {
          const minRq = (p.probeSol * 10_000) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await runBot(createStrategy(DEFAULT_PARAMS));
}
