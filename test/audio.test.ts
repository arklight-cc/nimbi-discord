import { describe, expect, it } from 'vitest';
import { discordPcmToMono16k, DISCORD_FRAME_BYTES, OpusOutStream } from '../src/index.ts';

/** 20 ms of 48 kHz stereo, with separate left and right values. */
const packet = (left: number, right = left) => {
  const b = Buffer.alloc(960 * 4);
  for (let i = 0; i < 960; i++) {
    b.writeInt16LE(left, i * 4);
    b.writeInt16LE(right, i * 4 + 2);
  }
  return b;
};

describe('converting Discord audio for recognition', () => {
  it('20 ms of 48 kHz stereo becomes 320 samples of 16 kHz mono', () => {
    const mono = discordPcmToMono16k(packet(16384, 0));
    expect(mono.length).toBe(320);
    expect(mono[0]).toBeCloseTo(0.25, 4); // mean of left and right
    expect(mono[319]).toBeCloseTo(0.25, 4);
  });
});

describe('the Opus send stream', () => {
  it('hands out one frame per read: silence when idle, sound when queued', () => {
    // A stand-in for the mixer: frames at level 7 once something is queued
    let queued = 0;
    const source = { nextFrame: () => (queued > 0 ? (queued--, Buffer.alloc(DISCORD_FRAME_BYTES, 7)) : null) };
    const seen: Buffer[] = [];
    const s = new OpusOutStream(source, { encode: (pcm) => (seen.push(Buffer.from(pcm)), Buffer.from([seen.length])) });
    expect(s.read()).toEqual(Buffer.from([1]));
    expect(seen[0]!.every((b) => b === 0)).toBe(true);
    queued = 1;
    while (s.read() && seen.at(-1)!.every((b) => b === 0)) { /* drain the silence read ahead */ }
    expect(seen.some((f) => f[0] === 7)).toBe(true);
    expect(seen.length).toBeLessThanOrEqual(4); // read-ahead is at most 1 or 2 frames
  });
  it('says when it has been quiet a while, and keeps the first frame found while paused', () => {
    let queued = 0;
    const source = { nextFrame: () => (queued > 0 ? (queued--, Buffer.alloc(DISCORD_FRAME_BYTES, 7)) : null) };
    const seen: Buffer[] = [];
    let idle = 0;
    const s = new OpusOutStream(source, { encode: (pcm) => (seen.push(Buffer.from(pcm)), Buffer.from([seen.length])) }, { idleFrames: 3, onIdle: () => idle++ });
    for (let i = 0; i < 6 && idle === 0; i++) s.read();
    expect(idle).toBe(1);
    expect(s.poll()).toBe(false);
    queued = 1;
    expect(s.poll()).toBe(true);
    expect(queued).toBe(0); // taken from the source and kept
    // the silence read ahead is gone: the next packet the player reads is the sound
    const next = s.read() as Buffer;
    expect(seen[next[0]! - 1]![0]).toBe(7);
  });
  it('takes frames from elsewhere the same way (a promise each), as when it runs in a process of its own', async () => {
    let queued = 0;
    const source = { nextFrame: () => new Promise<Buffer | null>((r) => setTimeout(() => r(queued > 0 ? (queued--, Buffer.alloc(DISCORD_FRAME_BYTES, 7)) : null), 1)) };
    const seen: Buffer[] = [];
    let idle = 0;
    const s = new OpusOutStream(source, { encode: (pcm) => (seen.push(Buffer.from(pcm)), Buffer.from([seen.length])) }, { idleFrames: 3, onIdle: () => idle++ });
    const next = () => new Promise<Buffer>((r) => { const b = s.read() as Buffer | null; if (b) return r(b); s.once('readable', () => r(s.read() as Buffer)); });
    for (let i = 0; i < 6 && idle === 0; i++) await next();
    expect(idle).toBe(1);
    expect(await s.poll()).toBe(false);
    queued = 1;
    expect(await s.poll()).toBe(true);
    expect(queued).toBe(0);
    const b = await next();
    expect(seen[b[0]! - 1]![0]).toBe(7);
  });
});
