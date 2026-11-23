import { Readable } from 'node:stream';
import { DISCORD_FRAME_BYTES } from './pcm.ts';

/** Where the frames come from (the playback mixer). null means nothing to play: silence is sent. */
export interface FrameSource {
  nextFrame(): Buffer | null;
}

export interface FrameEncoder {
  encode(pcmFrame: Buffer): Buffer;
}

/**
 * A never-ending stream of Opus packets. The player pulls one every 20 ms.
 *
 * Handing raw PCM to the library lets its conversion stage read about 19 frames (about 380 ms) ahead,
 * which delays stopping and ducking by that much (measured in the old bot's M0). Encoding to Opus here
 * and handing over one packet at a time keeps the read-ahead to 1 or 2 frames.
 */
export class OpusOutStream extends Readable {
  private readonly silence = Buffer.alloc(DISCORD_FRAME_BYTES);
  framesPulled = 0;

  constructor(
    readonly source: FrameSource,
    private readonly encoder: FrameEncoder,
  ) {
    super({ objectMode: true, highWaterMark: 1 });
  }

  override _read(): void {
    this.framesPulled++;
    this.push(this.encoder.encode(this.source.nextFrame() ?? this.silence));
  }
}
