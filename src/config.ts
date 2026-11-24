import { PERMISSIONS, z } from '@arklight/nimbi-kernel';

/**
 * [discord]. The bot token comes from the environment (DISCORD_TOKEN in .env), never from the config.
 * When to join or leave a call is the character's choice; this module only does it.
 */
export const discordConfigSchema = z.object({
  /** The server (guild) the bot works in. */
  guildId: z.string().default(''),
  /** The owner: the one who may use commands, and whose call she follows. */
  ownerUserId: z.string().default(''),
  /**
   * Receives the messages of everyone in the server too, not only the owner's (2026-11-25, the owner: she may
   * talk with anyone in the server). A DM from someone not in the server is never received.
   */
  others: z.boolean().default(true),
  /** Joins calls when asked. false: never joins (trial runs; the old --no-join). */
  voice: z.boolean().default(true),
  /** Receives the owner's direct messages. */
  dm: z.boolean().default(true),
  /**
   * Receives the owner's messages in the server's text channels. Messages that do not mention the bot
   * need the Message Content intent (Discord developer page -> Bot); without it, only mentions arrive.
   */
  channels: z.boolean().default(true),
  /** Registers the commands as Discord slash commands (owner only). */
  slash: z.boolean().default(true),
  /** What the owner may do through slash commands. */
  ownerPermissions: z.array(z.enum(PERMISSIONS as [string, ...string[]])).default(['observe', 'talk', 'control', 'memory']),
});
export type DiscordConfig = z.output<typeof discordConfigSchema>;

/** Lists what is missing before connecting, or throws nothing. */
export function requireIds(cfg: DiscordConfig, token: string | undefined): asserts token is string {
  const missing: string[] = [];
  if (!token) missing.push('DISCORD_TOKEN in .env');
  if (!cfg.guildId) missing.push('discord.guildId in the config');
  if (!cfg.ownerUserId) missing.push('discord.ownerUserId in the config');
  if (missing.length) throw new Error(`Discord settings are missing:\n${missing.map((m) => `  - ${m}`).join('\n')}`);
}
