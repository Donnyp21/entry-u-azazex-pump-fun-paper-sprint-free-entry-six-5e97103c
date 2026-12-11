// Pump.fun paper sprint entrypoint: strategy lives in strategy.ts.
// Tight-Trail Clean-Launch Pyramid Bot: only fresh, clean launches aged
// 4-30 slots are traded; size pyramids into confirmed strength and a
// tight trailing stop locks in gains before the round-trip to zero.
// Guardrails cap position size, concurrency, holding time and drawdown,
// so a single rug can never take the session with it.
import { runBot } from './vendor/makefun-bot.ts';
import { onBatch } from './strategy.ts';

await runBot({ onBatch });
