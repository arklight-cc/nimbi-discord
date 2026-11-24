import type { ModuleCatalog } from '@arklight/nimbi-kernel';
import { DiscordModule } from './module.ts';

export * from './config.ts';
export * from './module.ts';
export * from './opusStream.ts';
export * from './pcm.ts';
export * from './text.ts';

/** The modules this package offers to `nimbi run` (the kernel's [kernel] packages). */
export const nimbiModules: ModuleCatalog = {
  'discord': () => new DiscordModule(),
};
