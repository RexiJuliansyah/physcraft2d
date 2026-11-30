---
name: webcodecs-video-pipeline
description: Implements and debugs deterministic offline MP4 video and synchronized audio export using WebCodecs (VideoEncoder, AudioEncoder, VideoFrame, AudioData), mp4-muxer, and OfflineAudioContext in Physcraft Studio. Use when editing src/export/, src/audio/AudioCueRecorder.ts, src/audio/OfflineAudioMixer.ts, or export orchestration in StudioController.ts. Do not use for Rapier2D physics logic, PixiJS scene graph design, or React UI styling.
---

# WebCodecs Offline Video Pipeline (`VideoEncoder` + `mp4-muxer` + `OfflineAudioContext`)

Patterns and hard safeguards for exporting stutter-free, deterministic **60.00 FPS** H.264/AAC `.mp4` videos (`16:9` 1080p/4K and `9:16` Shorts) directly from the browser without OBS or VRAM leaks.

---

## 1. Capability Probing & Export Profiles (`ExportProfiles.ts`)

Always probe browser support before starting an export. Disable the `REC` trigger gracefully with a clear Chromium/Edge tooltip when `VideoEncoder` or `VideoFrame` is missing.

| Profile ID | Dimensions | FPS | Codec Preference Order | Target Bitrate |
|---|---|---|---|---|
| `1080p-16:9` | `1920 × 1080` | `60` | `avc1.640028` → `avc1.4d4028` → `avc1.42e028` | `12_000_000` (12 Mbps) |
| `4k-16:9` | `3840 × 2160` | `60` | `avc1.640034` → `avc1.640033` → `avc1.4d4033` | `35_000_000` (35 Mbps) |
| `shorts-9:16` | `1080 × 1920` | `60` | `avc1.640028` → `avc1.4d4028` → `avc1.42e028` | `12_000_000` (12 Mbps) |

Probe codecs sequentially using `VideoEncoder.isConfigSupported(...)` (and `AudioEncoder.isConfigSupported(...)` for `mp4a.40.2`, `48000 Hz`, `2` channels, `192_000` bps):

```ts
export async function resolveVideoConfig(profile: ExportProfile): Promise<VideoEncoderConfig | null> {
  for (const codec of profile.codecCandidates) {
    const config: VideoEncoderConfig = {
      codec,
      width: profile.width,
      height: profile.height,
      bitrate: profile.bitrate,
      framerate: 60,
      avc: { format: 'avc' }, // Required by mp4-muxer (not 'annexb')
    };
    const support = await VideoEncoder.isConfigSupported(config);
    if (support.supported) return support.config ?? config;
  }
  return null;
}
```

If `AudioEncoder` with `mp4a.40.2` is unsupported on the host browser (common on some Linux Chromium builds), fall back cleanly to video-only MP4 muxing and surface a non-blocking warning in `ExportModal`.

---

## 2. `mp4-muxer` Setup

Use `ArrayBufferTarget` with `fastStart: 'in-memory'` so the `moov` atom is written at the start of the file (instant seeking and immediate YouTube processing):

```ts
import { Muxer, ArrayBufferTarget } from 'mp4-muxer';

const target = new ArrayBufferTarget();
const muxer = new Muxer({
  target,
  video: { codec: 'avc', width: profile.width, height: profile.height },
  audio: hasAudio ? { codec: 'aac', numberOfChannels: 2, sampleRate: 48_000 } : undefined,
  fastStart: 'in-memory',
  firstTimestampBehavior: 'offset',
});
```

Wire encoder outputs directly into the muxer and capture fatal codec errors immediately:

```ts
let fatalError: Error | null = null;

const videoEncoder = new VideoEncoder({
  output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
  error: (err) => { fatalError = err; },
});
videoEncoder.configure(resolvedVideoConfig);
```

---

## 3. Deterministic Offline Frame Loop

1. **Isolate Preview Loop:** Cancel `requestAnimationFrame` completely before starting export.
2. **Prepare Deterministic State:**
   - Reset `SimulationEngine` with the locked seed (`tick = 0`).
   - Resize `PixiRenderer` to exact `(profile.width, profile.height)`, hide collision wireframe debug (`debugLayer.visible = false`), and re-layout `hudContainer` for the target aspect ratio (`16:9` or `9:16`).
   - Reset `AutoDirectorCamera` and `AudioCueRecorder`.
3. **Mirror `1x` + `0.25x` Auto Slow-Mo Stepping:**
   - Run the exact same `visualStepAccum` logic used during `1x` preview (when slow-mo is active, advance `0.25` per output frame so `1` fixed `1/60s` physics tick executes per `4` rendered frames with `alpha = 0.25, 0.50, 0.75, 1.0`).
   - Output timestamps MUST be exact integers derived from `frameIndex`:
     ```ts
     const FRAME_DURATION_US = Math.round(1_000_000 / 60); // 16667
     const timestamp = Math.round((frameIndex * 1_000_000) / 60);
     ```
4. **Synchronous Render + Immediate `VideoFrame.close()`:**
   Render and capture in the **exact same synchronous JavaScript turn** (zero `await` between `renderFrame` and `new VideoFrame`):
   ```ts
   renderer.renderFrame(alpha);
   const frame = new VideoFrame(renderer.canvas, {
     timestamp,
     duration: FRAME_DURATION_US,
   });
   try {
     videoEncoder.encode(frame, { keyFrame: frameIndex % 120 === 0 });
   } finally {
     frame.close(); // MANDATORY: releases GPU/VRAM immediately
   }
   ```
5. **Backpressure & Cancellation:**
   - If `fatalError` is set, throw immediately to exit the loop cleanly.
   - If `videoEncoder.encodeQueueSize > 8`, report `bufferStatus = 'busy'` and yield via `await waitForDequeue(videoEncoder)` (or `setTimeout(0)`) until queue size drops `<= 4`.
   - Even when the queue is clear, yield to the event loop every `8–10` frames (`await new Promise(r => setTimeout(r, 0))`) so the progress bar updates and the `Cancel Export` button stays responsive.
6. **Outro Hold & Safety Ceiling:**
   - Once `winnerFound` triggers, keep rendering `180` outro frames (`3.0s` at `60 FPS`) showcasing the `Winner Showcase Overlay`.
   - Enforce a configurable max-duration safety cap (e.g., `15 minutes = 54_000` frames) so an experimental no-hazard config cannot encode indefinitely.

---

## 4. Synchronized Offline Audio (`AudioCueRecorder` + `OfflineAudioMixer`)

### Critical Timestamp Rule (Auto Slow-Mo Parity)
Log every discrete event (`collision`, `eliminated`, `stageChanged`, `winnerFound`) and continuous lava rumble curve sample using **output video time (`frameIndex / 60`)**—NEVER raw `engine.simTime`. If `0.25x` Auto Slow-Mo runs for `2.5s`, `simTime` only advances `0.625s` while output video advances `2.5s`; using `frameIndex / 60` guarantees frame-accurate A/V sync across slow-mo transitions.

### Rendering & Encoding Audio
1. Compute `durationSec = totalFrames / 60` and `totalSamples = Math.ceil(durationSec * 48_000)`.
2. Instantiate `const offlineCtx = new OfflineAudioContext(2, totalSamples, 48_000)`.
3. Build the exact same master bus (`DynamicsCompressorNode` `-14dB, ratio 6` → master `GainNode`) and replay recorded cues through the shared pure factory in `src/audio/synthGraph.ts` (applying the same max `12` voice cap and `25ms` pitch-band cooldown).
4. Schedule the continuous filtered lava rumble curve via `gain.setValueAtTime(level, outputTimeSec)` at sampled intervals (e.g., every `0.1s`), ramping smoothly to `0` during the outro after `winnerFound`.
5. Call `const renderedBuffer = await offlineCtx.startRendering()`.
6. Slice `renderedBuffer` into `4096`-sample planar chunks and feed `AudioEncoder`:
   ```ts
   const CHUNK_FRAMES = 4096;
   const ch0 = renderedBuffer.getChannelData(0);
   const ch1 = renderedBuffer.getChannelData(1);

   for (let offset = 0; offset < renderedBuffer.length; offset += CHUNK_FRAMES) {
     if (abortSignal.aborted || fatalError) break;
     const frameCount = Math.min(CHUNK_FRAMES, renderedBuffer.length - offset);
     const planar = new Float32Array(frameCount * 2);
     planar.set(ch0.subarray(offset, offset + frameCount), 0);
     planar.set(ch1.subarray(offset, offset + frameCount), frameCount);

     const audioData = new AudioData({
       format: 'f32-planar',
       sampleRate: 48_000,
       numberOfFrames: frameCount,
       numberOfChannels: 2,
       timestamp: Math.round((offset * 1_000_000) / 48_000),
       data: planar,
     });
     try {
       audioEncoder.encode(audioData);
     } finally {
       audioData.close();
     }
     if (audioEncoder.encodeQueueSize > 16) {
       await new Promise((r) => setTimeout(r, 0));
     }
   }
   ```

---

## 5. Flush, Download & Guaranteed Restore (`try / finally`)

Always wrap the entire export session in `try / finally` so canceling or hitting a codec error never leaves the studio frozen or stuck at `3840×2160`:

```ts
try {
  // 1. Offline video frame loop
  // 2. Offline audio render & encode pass (if hasAudio && !aborted)
  // 3. Flush both encoders in order
  setStatus('flushing');
  await videoEncoder.flush();
  if (audioEncoder) await audioEncoder.flush();
  if (fatalError) throw fatalError;

  if (!abortSignal.aborted) {
    muxer.finalize();
    const blob = new Blob([target.buffer], { type: 'video/mp4' });
    triggerDownload(blob, `physcraft-${seed}-${profile.id}.mp4`);
  }
} finally {
  if (videoEncoder.state !== 'closed') videoEncoder.close();
  if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close();
  restorePreviewRendererState(); // Restore preview resolution, aspect ratio, debug layer, & rAF loop
}
```

---

## 6. Verification Checklist (Before Completing M4)

- Verify downloaded `.mp4` plays cleanly in Chrome/Edge and VLC with crisp In-Canvas HUD (`Live Survivors`, `Kill Feed`, `Tracking Reticle`, `Hazard Banner`, `Winner Showcase`) and audible synchronized collision/lava audio.
- If `ffprobe` is installed locally, confirm exact metadata:
  ```bash
  ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height,r_frame_rate,avg_frame_rate -of default=noprint_wrappers=1 physcraft-9421-1080p-16-9.mp4
  ```
  Expected: `codec_name=h264`, `width=1920`, `height=1080`, `r_frame_rate=60/1`, `avg_frame_rate=60/1`.
- Verify `Cancel Export` mid-run restores live preview cleanly with zero console errors or orphaned encoders.

---

## 7. Gotchas (High-Severity Traps)

1. **Instant VRAM Exhaustion:** Forgetting `videoFrame.close()` or `audioData.close()` leaks GPU memory on every tick and crashes the browser tab within seconds at 1080p/4K. Always close inside `finally`.
2. **All-Black Exported Video:** Placing any `await` between `renderer.renderFrame(alpha)` and `new VideoFrame(renderer.canvas, ...)` allows the WebGL compositor to clear the backbuffer when `preserveDrawingBuffer: false`. Capture synchronously before yielding.
3. **Audio Drift After `0.25x` Auto Slow-Mo:** Recording cues with `engine.simTime` instead of output video time `frameIndex / 60` pushes sound effects ahead of visuals the moment slow-mo engages.
4. **4K `NotSupportedError` on Level 4.0 Codec:** `avc1.640028` supports up to 1080p60 only. Always use `avc1.640034` / `avc1.640033` for `3840×2160 @ 60fps` and verify via `VideoEncoder.isConfigSupported()`.
5. **Distorted Robotic Audio (`f32` vs `f32-planar`):** `AudioBuffer.getChannelData()` stores channels sequentially (planar). Passing planar buffers with `format: 'f32'` (interleaved) mangles stereo audio—always declare `format: 'f32-planar'`.
6. **Silent Async Encoder Errors:** `VideoEncoder.encode()` does not throw synchronously on invalid codec frames; errors arrive in the constructor's `error` callback. Always track `fatalError` and check it inside the loop and before `muxer.finalize()`.
7. **Memory Pressure on Very Long 4K Exports:** `ArrayBufferTarget` buffers the entire MP4 in RAM. Keep default long-form bitrates sensible (`12 Mbps` for 1080p, `35 Mbps` for 4K) and display encoded MB size / progress in `ExportModal` so creators can monitor runs clearly.