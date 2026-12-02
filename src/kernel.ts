/**
 * What the core loads (`[kernel] packages`): the Discord module, run in a process of its own (nimbi-kernel's
 * RemoteModule). discord.js and the voice libraries are loaded only in that process, never in the core.
 * To run it in the core as before, name `.../nimbi-discord/src/index.ts` in packages and `discord.inprocess`.
 */
import { fileURLToPath } from 'node:url';
import { RemoteModule, type ModuleCatalog } from '@arklight/nimbi-kernel';

const DRIVER = fileURLToPath(new URL('./module.ts', import.meta.url));

export const nimbiModules: ModuleCatalog = {
  discord: () =>
    new RemoteModule({
      id: 'discord',
      configSection: 'discord',
      provides: ['voice', 'text', 'status'],
      entry: DRIVER,
      exportName: 'makeDiscordModule',
      spec: {
        voice: { mirror: ['channelId', 'ownerChannel()', 'calls()'], call: ['join'], send: ['leave'], output: 'setOutput' },
        text: { mirror: ['maxLength'], call: ['send', 'typing', 'react'] },
        status: { mirror: ['current'], send: ['set'] },
      },
      // the voice's arrival times (performance.now in that process)
      clockEvents: ['voice.audio', 'voice.other'],
    }),
};
