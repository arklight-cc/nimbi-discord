import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Kernel, type CommandSpec } from '@arklight/nimbi-kernel';
import { afterEach, describe, expect, it } from 'vitest';
import { DiscordModule, discordConfigSchema, slashDefinitions, slashLine, slashReply, stripMention } from '../src/index.ts';

describe('text helpers', () => {
  it('removes mentions of this bot only', () => {
    expect(stripMention('<@123> hello', '123')).toBe('hello');
    expect(stripMention('hi <@!123> there <@456>', '123')).toBe('hi  there <@456>');
    expect(stripMention('<@123>', '123')).toBe('');
  });

  it('turns kernel commands into slash commands that take one text option', () => {
    const spec = (name: string): CommandSpec => ({ name, summary: 's'.repeat(150), usage: `${name} [x]`, permission: 'observe', run: () => {} });
    const defs = slashDefinitions([spec('join'), spec('say')]);
    expect(defs.map((d) => d.name)).toEqual(['join', 'say']);
    expect(defs[0]!.description).toHaveLength(100);
    expect(defs[1]!.options[0]).toMatchObject({ name: 'args', description: 'say [x]', required: false });
  });

  it('builds the command line and the reply', () => {
    expect(slashLine('vol', ' -20 -35 ')).toBe('vol -20 -35');
    expect(slashLine('join', null)).toBe('join');
    expect(slashReply([], 0)).toBe('OK');
    expect(slashReply(['done'], 0)).toBe('```\ndone\n```');
    expect(slashReply(['nimbi: x: permission denied (needs admin)'], 126)).toContain('(exit 126)');
    const long = slashReply(['x'.repeat(5000)], 0);
    expect(long.length).toBeLessThanOrEqual(1900);
    expect(long.endsWith('...\n```')).toBe(true);
  });
});

describe('config', () => {
  it('has safe defaults: the owner cannot use admin commands from Discord', () => {
    const c = discordConfigSchema.parse({});
    expect(c.voice).toBe(true);
    expect(c.ownerPermissions).not.toContain('admin');
    expect(() => discordConfigSchema.parse({ ownerPermissions: ['root'] })).toThrow();
  });
});

describe('the discord module', () => {
  const saved = process.env.DISCORD_TOKEN;
  afterEach(() => {
    if (saved === undefined) delete process.env.DISCORD_TOKEN;
    else process.env.DISCORD_TOKEN = saved;
  });

  it('refuses to start without the token and ids, and says what is missing', async () => {
    delete process.env.DISCORD_TOKEN;
    const k = new Kernel({ config: { discord: { guildId: '1' } }, dataRoot: mkdtempSync(join(tmpdir(), 'discord-')) });
    k.add(new DiscordModule());
    const err = await k.start().catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('DISCORD_TOKEN in .env');
    expect((err as Error).message).toContain('discord.ownerUserId');
    expect((err as Error).message).not.toContain('discord.guildId');
  });
});
