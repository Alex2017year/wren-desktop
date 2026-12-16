// Recorded speech → 16 kHz mono WAV in the voice bar (Web Audio decodes and resamples).
import { encodeWav, SPEECH_SAMPLE_RATE } from '@shared/wav'

/** A recorded blob (WebM/Opus etc.) → 16 kHz mono WAV, decoded and resampled by Web Audio. */
export async function blobToWav(blob: Blob): Promise<Uint8Array> {
  const decodeCtx = new AudioContext()
  let decoded: AudioBuffer
  try {
    decoded = await decodeCtx.decodeAudioData(await blob.arrayBuffer())
  } finally {
    void decodeCtx.close()
  }
  const frames = Math.max(1, Math.ceil(decoded.duration * SPEECH_SAMPLE_RATE))
  const offline = new OfflineAudioContext(1, frames, SPEECH_SAMPLE_RATE)
  const src = offline.createBufferSource()
  src.buffer = decoded // multi-channel input is mixed down to the one output channel
  src.connect(offline.destination)
  src.start()
  const rendered = await offline.startRendering()
  return encodeWav(rendered.getChannelData(0), SPEECH_SAMPLE_RATE)
}
