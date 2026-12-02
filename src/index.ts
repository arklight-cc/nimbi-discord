import type { ModuleCatalog } from '@arklight/nimbi-kernel';
import { DiscordModule } from './module.ts';

export * from './config.ts';
export * from './module.ts';
export * from './opusStream.ts';
export * from './pcm.ts';
export * from './text.ts';

/** The module in the core's own process (the package's main entry, src/kernel.ts, runs it in a process of its own). */
export const nimbiModules: ModuleCatalog = {
  'discord.inprocess': () => new DiscordModule(),
};
