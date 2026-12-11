// Pump.fun paper sprint entrypoint: strategy lives in strategy.ts.
import { runBot } from './vendor/makefun-bot.ts';
import { onBatch } from './strategy.ts';

await runBot({ onBatch });
