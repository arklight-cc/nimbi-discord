import { Readable } from 'node:stream';
import type { FrameSource } from '@arklight/nimbi-kernel';
import { DISCORD_FRAME_BYTES } from './pcm.ts';

export interface FrameEncoder {
  encode(pcmFrame: Buffer): Buffer;
}

/**
 * A never-ending stream of Opus packets. The player pulls one every 20 ms.
 *
 * Handing raw PCM to the library lets its conversion stage read about 19 frames (about 380 ms) ahead,
 * which delays stopping and ducking by that much (measured in the old bot's M0). Encoding to Opus here
 * and handing over one packet at a time keeps the read-ahead to 1 or 2 frames.
 *
 * Discord shows her as speaking (the green ring) for as long as packets are sent, silence too
 * (2026-11-28, the owner: the ring never went off). So after `idleFrames` of silence in a row `onIdle`
 * is called, for the player to pause; while paused, `poll()` looks for sound and keeps the first frame.
 */
export class OpusOutStream extends Readable {
  private readonly silence = Buffer.alloc(DISCORD_FRAME_BYTES);
  framesPulled = 0;
  private quiet = 0;
  private pending: Buffer | null = null;

  constructor(
    readonly source: FrameSource,
    private readonly encoder: FrameEncoder,
    private readonly idle?: { idleFrames: number; onIdle: () => void },
  ) {
    super({ objectMode: true, highWaterMark: 1 });
  }

  override _read(): void {
    this.framesPulled++;
    const frame = this.pending ?? this.source.nextFrame();
    this.pending = null;
    if (frame) this.quiet = 0;
    else if (++this.quiet === this.idle?.idleFrames) this.idle.onIdle();
    this.push(this.encoder.encode(frame ?? this.silence));
  }

  /**
   * While paused: true when there is sound again. Its first frame is kept, and the silence read ahead before the
   * pause is dropped, so the sound is what the player reads next (20 ms sooner).
   */
  poll(): boolean {
    if (this.pending) return true;
    const frame = this.source.nextFrame();
    if (!frame) return false;
    this.pending = frame;
    this.quiet = 0;
    // reading the waiting silence makes the stream read again at once: the kept frame goes in its place
    if (this.readableLength > 0) this.read();
    return true;
  }
}
