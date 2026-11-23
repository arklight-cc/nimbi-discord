import type { CommandSpec } from '@arklight/nimbi-kernel';

/** Discord allows 2000 characters per message; leave room. */
export const MAX_MESSAGE = 1900;

/**
 * A message's text without the mentions of this bot. A message that was only the mention becomes ''.
 */
export function stripMention(content: string, botId: string): string {
  return content.replace(new RegExp(`<@!?${botId}>`, 'g'), '').trim();
}

/** Discord slash command definitions made from the kernel's commands: each takes its arguments as one text option. */
export function slashDefinitions(specs: readonly CommandSpec[]) {
  return specs
    .filter((s) => /^[a-z0-9_-]{1,32}$/.test(s.name))
    .slice(0, 100) // Discord's limit per server
    .map((s) => ({
      name: s.name,
      description: (s.summary || s.name).slice(0, 100),
      options: [{ name: 'args', description: (s.usage ?? s.name).slice(0, 100), type: 3 /* string */, required: false }],
    }));
}

/** The command line a slash command stands for. */
export function slashLine(name: string, args: string | null): string {
  return args?.trim() ? `${name} ${args.trim()}` : name;
}

/** The reply to a slash command: what it printed, the exit code when it failed, cut to fit. */
export function slashReply(lines: string[], code: number): string {
  let text = lines.join('\n').trim();
  if (code !== 0) text = `${text}\n(exit ${code})`.trim();
  if (!text) return 'OK';
  const block = (t: string) => '```\n' + t + '\n```';
  if (block(text).length <= MAX_MESSAGE) return block(text);
  return block(text.slice(0, MAX_MESSAGE - 20) + '\n...');
}
