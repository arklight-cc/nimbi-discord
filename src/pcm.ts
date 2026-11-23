/** Discord audio: 48 kHz, stereo, 16-bit, 20 ms per frame. */
export const DISCORD_RATE = 48_000;
export const DISCORD_CHANNELS = 2;
export const DISCORD_FRAME_BYTES = (DISCORD_RATE / 50) * DISCORD_CHANNELS * 2; // 3840

/** Converts Discord's 48 kHz stereo 16-bit audio to 16 kHz mono in -1..1 (averaging 3 samples), for speech recognition. */
export function discordPcmToMono16k(pcm: Buffer): Float32Array {
  const frames = Math.floor(pcm.length / 4);
  const out = new Float32Array(Math.floor(frames / 3));
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    for (let j = 0; j < 3; j++) {
      const at = (i * 3 + j) * 4;
      sum += pcm.readInt16LE(at) + pcm.readInt16LE(at + 2);
    }
    out[i] = sum / 6 / 32768;
  }
  return out;
}
