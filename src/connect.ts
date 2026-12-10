import { entersState, joinVoiceChannel, VoiceConnectionStatus, type VoiceConnection } from '@discordjs/voice';
import { ChannelType, Client, Events, GatewayIntentBits, Partials, type Guild } from 'discord.js';
import type { Logger } from '@arklight/nimbi-kernel';

/**
 * Logs in. dm: receive direct messages. channels: receive server text channels.
 * Reading messages that do not mention the bot needs the Message Content intent (switched on in the
 * Discord developer page). When it is off, this logs in again without it (then only mentions are read).
 * Whether it is on: client.options.intents.has(GatewayIntentBits.MessageContent).
 */
export async function login(token: string, o: { dm: boolean; channels: boolean }, log: Logger): Promise<Client<true>> {
  const make = (content: boolean) =>
    new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildVoiceStates,
        // typing, to wait for the next message before replying
        ...(o.dm ? [GatewayIntentBits.DirectMessages, GatewayIntentBits.DirectMessageTyping] : []),
        ...(o.channels ? [GatewayIntentBits.GuildMessages, GatewayIntentBits.GuildMessageTyping] : []),
        ...(o.channels && content ? [GatewayIntentBits.MessageContent] : []),
      ],
      // a DM channel is not known until its first message, so accept it partial
      partials: o.dm ? [Partials.Channel] : [],
    });
  const start = async (client: Client) => {
    const ready = new Promise<Client<true>>((resolve) => client.once(Events.ClientReady, (c) => resolve(c)));
    await client.login(token);
    return ready;
  };
  let c: Client<true>;
  try {
    c = await start(make(o.channels));
  } catch (e) {
    if (!o.channels || !/disallowed intents/i.test(e instanceof Error ? e.message : String(e))) throw e;
    log.warn('the Message Content intent is off, so in server channels only mentions are read (turn it on in the Discord developer page -> Bot)');
    c = await start(make(false));
  }
  log.info(`logged in as ${c.user.tag}`);
  return c;
}

export type Joined = { readonly connection: VoiceConnection; channelName: string; stop: () => void };

/**
 * Joins a voice channel and rejoins when the connection drops.
 * onReady runs every time the connection becomes usable (the first time and after each rejoin).
 */
export async function joinAndKeep(
  client: Client<true>,
  guildId: string,
  channelId: string,
  onReady: (connection: VoiceConnection, rejoin: boolean) => void,
  log: Logger,
): Promise<Joined> {
  const guild: Guild = await client.guilds.fetch(guildId);
  const channel = await guild.channels.fetch(channelId);
  if (!channel || (channel.type !== ChannelType.GuildVoice && channel.type !== ChannelType.GuildStageVoice)) {
    throw new Error(`not a voice channel: ${channelId}`);
  }

  let stopped = false;
  let attempt = 0;
  let first = true;
  const backoff = [1000, 2000, 4000, 8000, 15000];
  let current!: VoiceConnection;

  const connect = async (): Promise<VoiceConnection> => {
    const connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: guild.id,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: false, // needed to hear
      selfMute: false,
    });
    current = connection;
    connection.on('stateChange', (a, b) => {
      if (a.status !== b.status) log.debug(`connection: ${a.status} -> ${b.status}`);
    });
    connection.on('error', (e) => log.warn(`connection error: ${e.message}`));
    // the voice library's own notes, the last few kept to say where a join got stuck (keys and session ids hidden)
    const trail: string[] = [];
    connection.on('debug', (m) => {
      const line = m.replace(/"(token|session_id|secret_key)"\s*:\s*("[^"]*"|\[[^\]]*\])/g, '"$1":"…"').slice(0, 300);
      trail.push(line);
      if (trail.length > 6) trail.shift();
      log.debug(`voice: ${line}`);
    });

    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      if (stopped) return;
      const lostAt = performance.now();
      try {
        // moving channels or a short drop reconnects on its own within 5 s
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
        await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
        log.info(`recovered on its own (${Math.round(performance.now() - lostAt)} ms)`);
      } catch {
        if (connection.state.status !== VoiceConnectionStatus.Destroyed) connection.destroy();
        void rejoin(lostAt);
      }
    });

    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
    } catch (e) {
      const at = connection.state.status;
      if (at !== VoiceConnectionStatus.Destroyed) connection.destroy();
      const why = e instanceof Error ? e.message : String(e);
      throw new Error(`${why} (stuck at ${at}${trail.length ? `; last: ${trail.slice(-3).join(' | ')}` : ''})`);
    }
    attempt = 0;
    onReady(connection, !first);
    first = false;
    return connection;
  };

  const rejoin = async (lostAt: number): Promise<void> => {
    while (!stopped) {
      const wait = backoff[Math.min(attempt, backoff.length - 1)]!;
      attempt++;
      log.info(`rejoining (attempt ${attempt}, in ${wait} ms)`);
      await new Promise((r) => setTimeout(r, wait));
      if (stopped) return;
      try {
        await connect();
        log.info(`rejoined (${Math.round(performance.now() - lostAt)} ms after the drop)`);
        return;
      } catch (e) {
        log.warn(`rejoin failed: ${e instanceof Error ? e.message : String(e)}`);
        if (current.state.status !== VoiceConnectionStatus.Destroyed) current.destroy();
      }
    }
  };

  await connect();
  log.info(`joined #${channel.name}`);
  return {
    get connection() {
      return current;
    },
    channelName: channel.name,
    stop: () => {
      stopped = true;
      if (current.state.status !== VoiceConnectionStatus.Destroyed) current.destroy();
    },
  };
}
