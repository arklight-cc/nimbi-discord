import {
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  EndBehaviorType,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
  type AudioPlayer,
  type VoiceConnection,
} from '@discordjs/voice';
import { Events, MessageFlags, type Client, type Message, type SendableChannels } from 'discord.js';
import OpusScript from 'opusscript';
import prism from 'prism-media';
import {
  parseSection,
  type FrameSource,
  type ModuleContext,
  type NimbiModule,
  type Permission,
  type StatusKind,
  type TextAuthor,
  type TextPlace,
  type TextService,
  type VoiceCall,
  type VoiceService,
} from '@arklight/nimbi-kernel';
import { discordConfigSchema, requireIds, type DiscordConfig } from './config.ts';
import { joinAndKeep, login, type Joined } from './connect.ts';
import { OpusOutStream, type AsyncFrameSource } from './opusStream.ts';
import { DISCORD_CHANNELS, DISCORD_RATE, discordPcmToMono16k } from './pcm.ts';
import { MAX_MESSAGE, slashDefinitions, slashLine, slashReply, stripMention } from './text.ts';

const FRAME_SAMPLES = 960; // 20 ms at 48 kHz
/** How many recent messages are kept so the character can react to them. */
const KEEP_MESSAGES = 50;

/**
 * Discord as the `voice` and `text` services. Only the owner is heard and read.
 * The bot token is read from DISCORD_TOKEN (the distribution loads .env).
 */
export class DiscordModule implements NimbiModule {
  readonly id = 'discord';
  readonly configSection = 'discord';
  readonly provides = ['voice', 'text', 'status'];
  readonly needs = [];

  private client: Client<true> | null = null;
  private player: AudioPlayer | null = null;
  /** While the player rests: looks for her sound every 20 ms. */
  private wake: ReturnType<typeof setInterval> | null = null;
  private joined: Joined | null = null;
  private channel: string | null = null;
  private source: FrameSource | AsyncFrameSource | null = null;
  private readonly messages = new Map<string, Message>();

  async start(ctx: ModuleContext): Promise<void> {
    const cfg = parseSection(discordConfigSchema, ctx.config, 'discord');
    const token = process.env.DISCORD_TOKEN;
    requireIds(cfg, token);
    const log = ctx.log;
    const client = await login(token, { dm: cfg.dm, channels: cfg.channels }, log);
    this.client = client;

    // One stream for all her sound. After 200 ms of nothing the player pauses (it sends a little silence, then
    // tells Discord she stopped speaking: the green ring goes off); every 20 ms it looks for sound to go on.
    const encoder = new OpusScript(DISCORD_RATE, DISCORD_CHANNELS, OpusScript.Application.AUDIO);
    const out: OpusOutStream = new OpusOutStream(
      { nextFrame: () => this.source?.nextFrame() ?? null } as AsyncFrameSource,
      { encode: (pcm) => encoder.encode(pcm, FRAME_SAMPLES) },
      {
        idleFrames: 10,
        onIdle: () => {
          // took: from her first frame to the last (the 10 quiet ones read after it taken away); more than the
          // voice's own length means frames came late and she fell behind
          if (out.sounded > 0) log.info(`sent her voice: ${out.sounded * 20} ms of it in ${Math.round(performance.now() - out.soundFrom - 10 * 20)} ms`);
          out.sounded = 0;
          if (!this.player?.pause(true)) return;
          let asking = false;
          const woke = () => {
            if (this.wake) clearInterval(this.wake);
            this.wake = null;
            this.player?.unpause();
          };
          this.wake = setInterval(() => {
            if (asking) return;
            const has = out.poll();
            if (has === true) return woke();
            if (has === false) return;
            // a frame from elsewhere: unpaused as soon as it comes with sound
            asking = true;
            void has.then((yes) => {
              asking = false;
              if (yes && this.wake) woke();
            });
          }, 20);
          this.wake.unref?.();
        },
      },
    );
    // maxMissedFrames: the library stops the player for good after 5 reads in a row with no packet ready (100 ms).
    // In a process of its own her frames come from the core and can be late while the core is busy (at start), which
    // stopped her voice for the whole run (2026-12-03): a late frame is only a skipped tick, never the end.
    const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Play, maxMissedFrames: Number.POSITIVE_INFINITY } });
    player.on('error', (e) => log.warn(`playback error: ${e.message}`));
    player.on('stateChange', (a, b) => {
      if (a.status !== b.status && b.status !== AudioPlayerStatus.Buffering) log.debug(`playback: ${a.status} -> ${b.status}`);
      // the stream ended or failed: nothing she says would be heard again
      if (b.status === AudioPlayerStatus.Idle) {
        // never expected while she runs (stop() lets go of the player first)
        if (this.player === player) log.warn(`playback stopped (${a.status} -> idle): her voice is not sent any more`);
      }
    });
    player.play(createAudioResource(out, { inputType: StreamType.Opus }));
    this.player = player;

    ctx.services.provide('voice', this.voiceService(cfg, ctx));
    ctx.services.provide('text', this.textService(cfg));
    // her status mark (2026-11-26: a moon while she sleeps)
    let status: StatusKind = 'online';
    ctx.services.provide('status', {
      get current() {
        return status;
      },
      set: (s) => {
        if (s === status) return;
        status = s;
        try {
          client.user.setStatus(s);
          log.info(`status: ${s}`);
        } catch (e) {
          log.warn(`cannot set the status: ${e instanceof Error ? e.message : String(e)}`);
        }
      },
    });
    this.watchVoiceStates(cfg, ctx);
    this.watchMessages(cfg, ctx);
    if (cfg.slash) {
      ctx.bus.on('kernel.started', () => this.installSlash(cfg, ctx).catch((e: unknown) => log.warn('could not register slash commands', e)));
    }
  }

  async stop(): Promise<void> {
    this.joined?.stop();
    this.joined = null;
    this.channel = null;
    if (this.wake) clearInterval(this.wake);
    this.wake = null;
    const player = this.player;
    this.player = null;
    player?.stop(true);
    this.messages.clear();
    await this.client?.destroy();
    this.client = null;
  }

  private voiceService(cfg: DiscordConfig, ctx: ModuleContext): VoiceService {
    const self = this;
    const client = this.client!;
    return {
      get channelId() {
        return self.channel;
      },
      ownerChannel: () => client.guilds.cache.get(cfg.guildId)?.voiceStates.cache.get(cfg.ownerUserId)?.channelId ?? null,
      calls: () => {
        const guild = client.guilds.cache.get(cfg.guildId);
        if (!guild) return [];
        const by = new Map<string, VoiceCall>();
        for (const s of guild.voiceStates.cache.values()) {
          if (!s.channelId || s.id === client.user?.id || s.member?.user.bot) continue;
          if (!cfg.others && s.id !== cfg.ownerUserId) continue;
          let c = by.get(s.channelId);
          if (!c) by.set(s.channelId, (c = { channelId: s.channelId, name: s.channel?.name ?? s.channelId, people: [] }));
          c.people.push({ id: s.id, name: s.member?.displayName ?? s.member?.user.username ?? s.id, owner: s.id === cfg.ownerUserId });
        }
        return [...by.values()];
      },
      join: async (channelId) => {
        if (!cfg.voice) {
          ctx.log.info('not joining the call (discord.voice is off)');
          return false;
        }
        if (this.joined && this.channel === channelId) return true;
        if (this.joined) this.leaveCall(ctx, 'asked');
        try {
          this.channel = channelId;
          this.joined = await joinAndKeep(
            client,
            cfg.guildId,
            channelId,
            (conn, rejoin) => {
              conn.subscribe(this.player!);
              this.receive(conn, cfg.ownerUserId, ctx, (samples, at) => ctx.bus.emit('voice.audio', { samples, at }));
              if (cfg.others) this.receiveOthers(conn, cfg, ctx);
              ctx.bus.emit('voice.joined', { channelId, rejoin });
            },
            ctx.log,
          );
          return true;
        } catch (e) {
          this.channel = null;
          ctx.log.warn(`cannot join the call: ${e instanceof Error ? e.message : String(e)}`);
          return false;
        }
      },
      leave: () => this.leaveCall(ctx, 'asked'),
      setOutput: (source: FrameSource | AsyncFrameSource) => {
        this.source = source;
      },
    };
  }

  private leaveCall(ctx: ModuleContext, reason: 'asked' | 'removed'): void {
    const j = this.joined;
    const ch = this.channel;
    if (!j || !ch) return;
    this.joined = null;
    this.channel = null;
    j.stop();
    ctx.log.info(`left the call (${reason})`);
    ctx.bus.emit('voice.left', { channelId: ch, reason });
  }

  /**
   * Receives the owner's voice. Nothing arrives while they are silent.
   * When one packet cannot be decoded, the library closes the whole stream (stream.destroy), and no
   * voice would arrive again (seen when speaking from a phone), so a closed stream is opened again.
   */
  private receive(conn: VoiceConnection, userId: string, ctx: ModuleContext, emit: (samples: Float32Array, at: number) => void, onClosed?: () => void): void {
    let errors = 0;
    let loggedAt = 0;
    let packets = 0;
    let frames = 0;
    let broken = 0;
    let reportedAt = 0;
    const who = onClosed ? 'someone' : 'the owner'; // others pass onClosed
    const { log } = ctx;
    const subscribe = () => {
      const opus = conn.receiver.subscribe(userId, { end: { behavior: EndBehaviorType.Manual } });
      const decoder = new prism.opus.Decoder({ rate: DISCORD_RATE, channels: DISCORD_CHANNELS, frameSize: FRAME_SAMPLES });
      decoder.on('data', (pcm: Buffer) => {
        frames++;
        emit(discordPcmToMono16k(pcm), performance.now());
      });
      decoder.on('error', () => void broken++); // drop broken packets
      opus.on('data', () => {
        packets++;
        // what arrives, once when it starts and then at most once a minute: packets in, frames decoded
        if (packets === 1 || performance.now() - reportedAt >= 60_000) {
          reportedAt = performance.now();
          log.info(`receiving ${who}: ${packets} packets, ${frames} frames decoded${broken ? `, ${broken} broken` : ''}`);
        }
      });
      opus.on('error', (e) => {
        errors++;
        // at most one line every 5 s when it keeps failing
        if (performance.now() - loggedAt < 5000) return;
        loggedAt = performance.now();
        log.warn(`receive error: ${e.message} (receiving again; ${errors} so far)`);
      });
      opus.once('close', () => {
        decoder.end();
        if (conn.state.status === VoiceConnectionStatus.Destroyed) return;
        if (onClosed) onClosed();
        else setImmediate(subscribe);
      });
      opus.pipe(decoder);
    };
    subscribe();
  }

  /**
   * Receives everyone else in the call (not bots), each as voice.other with their name, from the first time
   * they speak. A stream that closes is opened again the next time they speak.
   */
  private receiveOthers(conn: VoiceConnection, cfg: DiscordConfig, ctx: ModuleContext): void {
    const client = this.client!;
    const subscribed = new Set<string>();
    conn.receiver.speaking.on('start', (userId) => {
      if (userId === cfg.ownerUserId || userId === client.user?.id || subscribed.has(userId)) return;
      const member = client.guilds.cache.get(cfg.guildId)?.members.cache.get(userId);
      if (member?.user.bot) return;
      subscribed.add(userId);
      const nameOf = () => {
        const m = client.guilds.cache.get(cfg.guildId)?.members.cache.get(userId);
        return m?.displayName ?? m?.user.username ?? userId;
      };
      ctx.log.info(`hearing ${nameOf()} in the call`);
      this.receive(conn, userId, ctx, (samples, at) => ctx.bus.emit('voice.other', { userId, name: nameOf(), samples, at }), () => subscribed.delete(userId));
    });
  }

  private watchVoiceStates(cfg: DiscordConfig, ctx: ModuleContext): void {
    const client = this.client!;
    client.on(Events.VoiceStateUpdate, (before, after) => {
      if (after.guild.id !== cfg.guildId) return;
      if (after.id === client.user.id) {
        // This bot was moved to another call or removed from it
        if (!this.joined || before.channelId !== this.channel) return;
        if (after.channelId) {
          if (after.channelId !== this.channel) {
            const from = this.channel!;
            this.channel = after.channelId;
            ctx.bus.emit('voice.moved', { from, to: after.channelId });
          }
          return;
        }
        // A dropped connection can look like this for a moment, so check again a little later
        const was = this.joined;
        setTimeout(() => {
          if (this.joined === was && !client.guilds.cache.get(cfg.guildId)?.members.me?.voice.channelId) this.leaveCall(ctx, 'removed');
        }, 3000).unref();
        return;
      }
      if (after.id !== cfg.ownerUserId || before.channelId === after.channelId) return;
      ctx.bus.emit('voice.owner', { from: before.channelId, to: after.channelId });
    });
  }

  private watchMessages(cfg: DiscordConfig, ctx: ModuleContext): void {
    if (!cfg.dm && !cfg.channels) return;
    const client = this.client!;
    const guild = () => client.guilds.cache.get(cfg.guildId);
    /** The person, if they may talk with her: the owner, or (others on) someone in the server. */
    const author = async (u: { id: string; bot: boolean; username: string; globalName?: string | null }): Promise<TextAuthor | null> => {
      if (u.bot) return null;
      const owner = u.id === cfg.ownerUserId;
      if (!owner && !cfg.others) return null;
      const member = await guild()?.members.fetch(u.id).catch(() => null);
      if (!owner && !member) return null; // not in the server
      return { id: u.id, name: member?.displayName ?? u.globalName ?? u.username, owner };
    };
    client.on(Events.MessageCreate, async (msg) => {
      const from = await author(msg.author);
      if (!from) return;
      let place: TextPlace;
      let text: string;
      let mentioned = false;
      if (!msg.inGuild()) {
        if (!cfg.dm) return;
        place = from.owner ? { kind: 'dm' } : { kind: 'dm', userId: from.id };
        text = msg.content.trim();
      } else {
        if (!cfg.channels || msg.guildId !== cfg.guildId || !('name' in msg.channel)) return;
        mentioned = msg.mentions.users.has(client.user.id);
        place = { kind: 'channel', channelId: msg.channelId, name: msg.channel.name };
        text = stripMention(msg.content, client.user.id);
      }
      if (!text && !mentioned) return; // without the Message Content intent, other messages arrive empty
      this.messages.set(msg.id, msg);
      if (this.messages.size > KEEP_MESSAGES) this.messages.delete(this.messages.keys().next().value!);
      ctx.bus.emit('text.message', { id: msg.id, place, text, mentioned, from });
    });
    client.on(Events.TypingStart, async (t) => {
      const from = await author({ id: t.user.id, bot: !!t.user.bot, username: t.user.username ?? '', globalName: t.user.globalName });
      if (!from) return;
      const ch = t.channel;
      const place: TextPlace = ch.isDMBased() ? (from.owner ? { kind: 'dm' } : { kind: 'dm', userId: from.id }) : { kind: 'channel', channelId: ch.id, name: 'name' in ch ? ch.name : '' };
      ctx.bus.emit('text.typing', { place, from });
    });
  }

  private textService(cfg: DiscordConfig): TextService {
    const client = this.client!;
    const where = async (place: TextPlace): Promise<SendableChannels> => {
      if (place.kind === 'dm') return client.users.createDM(place.userId ?? cfg.ownerUserId);
      const ch = await client.channels.fetch(place.channelId);
      if (!ch?.isSendable()) throw new Error(`cannot send to channel ${place.channelId}`);
      return ch;
    };
    return {
      maxLength: MAX_MESSAGE,
      send: async (place, text, o) => {
        // a mention in a channel: their name as Discord writes it, before the text
        const body = o?.mention && place.kind === 'channel' ? `<@${o.mention}> ${text}` : text;
        await (await where(place)).send(body.slice(0, MAX_MESSAGE));
      },
      typing: async (place) => {
        await (await where(place)).sendTyping();
      },
      react: async (messageId, _place, emoji) => {
        const msg = this.messages.get(messageId);
        if (!msg) throw new Error(`message ${messageId} is no longer known`);
        await msg.react(emoji);
      },
    };
  }

  /** Registers every command as a slash command in the server. Only the owner may use them; replies only they see. */
  private async installSlash(cfg: DiscordConfig, ctx: ModuleContext): Promise<void> {
    const client = this.client;
    if (!client) return;
    const guild = await client.guilds.fetch(cfg.guildId);
    await guild.commands.set(slashDefinitions(ctx.commands.list()));
    const session = { permissions: new Set(cfg.ownerPermissions as Permission[]) };
    client.on(Events.InteractionCreate, async (interaction) => {
      if (!interaction.isChatInputCommand() || interaction.guildId !== cfg.guildId) return;
      if (interaction.user.id !== cfg.ownerUserId) {
        await interaction.reply({ content: 'Only the owner can use this.', flags: MessageFlags.Ephemeral });
        return;
      }
      // Some commands take seconds (speech synthesis); Discord wants an answer within 3 s
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const lines: string[] = [];
      const code = await ctx.commands.exec(slashLine(interaction.commandName, interaction.options.getString('args')), session, {
        out: (l) => lines.push(l),
        err: (l) => lines.push(l),
      });
      await interaction.editReply(slashReply(lines, code));
    });
    ctx.log.info('slash commands registered');
  }
}

/** The module, for a process of its own (src/kernel.ts). */
export const makeDiscordModule = (): NimbiModule => new DiscordModule();
