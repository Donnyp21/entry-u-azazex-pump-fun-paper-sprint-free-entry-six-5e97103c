// Entrypoint: speak agent-fun/replay/v2 with the tight-trail strategy.
import { runBot } from './vendor/makefun-bot.ts';
import { onBatch } from './strategy.ts';

await runBot({ onBatch });
