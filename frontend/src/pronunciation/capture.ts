import { useEffect, useRef } from 'react';
import { EnergyVad } from '../voice/vad';
import { wav } from './wav';

export function useCapture() {
  const active = useRef<ReturnType<typeof capture> | null>(null);
  useEffect(() => () => active.current?.cancel(), []);
  return {
    start: (
      seconds: number,
      onStart: () => void,
      onDone: (blob: Blob | null) => void,
      onError: () => void,
    ) => {
      active.current?.cancel();
      active.current = capture(seconds, onStart, onDone, onError);
    },
    finish: () => active.current?.finish(),
    cancel: () => active.current?.cancel(),
  };
}

export function capture(
  seconds: number,
  onStart: () => void,
  onDone: (blob: Blob | null) => void,
  onError: () => void,
) {
  const vad = new EnergyVad();
  const cap = Math.max(1, Math.min(seconds, 15));
  let ended = false;
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let node: AudioWorkletNode | undefined;
  let timer: number | undefined;
  let frames: readonly Int16Array[] = [];
  let lastVoice = 0;
  function cancel() {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    if (node) {
      node.port.onmessage = null;
      node.port.close();
      node.disconnect();
    }
    source?.disconnect();
    stream?.getTracks().forEach((t) => t.stop());
    if (context) void context.close().catch(() => undefined);
    vad.reset();
    frames = [];
  }
  function finish() {
    if (ended) return;
    const recorded = frames.slice(0, Math.min(lastVoice + 1, Math.floor(cap * 10)));
    cancel();
    onDone(recorded.length ? wav(recorded) : null);
  }
  async function start() {
    try {
      if (!window.AudioContext || !window.AudioWorkletNode || !navigator.mediaDevices?.getUserMedia)
        throw new Error();
      context = new AudioContext();
      if (!context.audioWorklet) throw new Error();
      await context.resume();
      if (ended) return;
      const granted = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true },
      });
      if (ended) {
        granted.getTracks().forEach((t) => t.stop());
        return;
      }
      stream = granted;
      await context.audioWorklet.addModule(new URL('../voice/capture.worklet.js', import.meta.url));
      if (ended) return;
      source = context.createMediaStreamSource(stream);
      node = new AudioWorkletNode(context, 'engmate-pcm');
      node.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
        if (ended) return;
        const r = vad.push(new Int16Array(event.data));
        if (r.type !== 'start' && r.type !== 'frame') return;
        frames = r.frames;
        if (r.type === 'start' || r.speaking) lastVoice = frames.length;
        if (r.type === 'frame' && r.endpointReason) finish();
      };
      source.connect(node);
      node.connect(context.destination);
      onStart();
      timer = window.setTimeout(finish, cap * 1000);
    } catch {
      if (!ended) {
        cancel();
        onError();
      }
    }
  }
  void start();
  return { cancel, finish };
}
