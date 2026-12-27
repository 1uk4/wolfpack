// The dictation engine: microphone → 16 kHz PCM → Deepgram socket → transcript appended once at the end of a run.
// Everything the browser provides (mic, audio context, socket) comes in through `DictationEnv`, so the engine runs against fakes.
import type { MintResult } from "./warm-minter";

export type DictationPhase = "idle" | "connecting" | "recording" | "stopping";

/** Frames kept while the socket is still opening: about 10 s of audio. Past that the oldest are dropped. */
export const MAX_BUFFERED_FRAMES = 40;
/** The meter's range: quieter than the floor reads 0, louder than the ceiling reads 1. */
export const METER_FLOOR_DB = -50;
export const METER_CEILING_DB = -10;
/** The meter is sampled at this interval; the latest level is never reset between samples. */
export const METER_TICK_MS = 60;
/** The meter's rolling history: 48 cells x 60ms is about 2.9s of recent loudness. */
export const METER_CELLS = 48;
/** The history with the newest sample on the right and the oldest shifted out. */
export function pushLevel(ring: readonly number[], level: number): number[] {
  return [...ring.slice(1), level];
}
/** After CloseStream the run is closed anyway when the provider has not answered by then. */
const SAFETY_CLOSE_MS = 3000;

const LISTEN_URL = "wss://api.deepgram.com/v1/listen?model=nova-3&encoding=linear16&sample_rate=16000&channels=1&endpointing=300&interim_results=false";

/** RMS (0..1 samples) to a 0..1 meter level, linear in dB between the floor and the ceiling. */
export function rmsToLevel(rms: number): number {
  if (!(rms > 0)) return 0;
  const db = 20 * Math.log10(rms);
  return Math.min(1, Math.max(0, (db - METER_FLOOR_DB) / (METER_CEILING_DB - METER_FLOOR_DB)));
}

/** Joins dictated text onto what is already in the field: one space, none after whitespace or before closing punctuation. */
export function appendTranscript(existing: string, add: string): string {
  if (add === "") return existing;
  if (existing === "" || /\s$/.test(existing)) return existing + add;
  if (/^[\s,.;:!?)\]}%]/.test(add)) return existing + add;
  return `${existing} ${add}`;
}

export interface TrackLike {
  stop(): void;
}
export interface StreamLike {
  getTracks(): TrackLike[];
}
export interface SocketLike {
  onopen: (() => void) | null;
  onmessage: ((e: { data: string }) => void) | null;
  onclose: ((e: { code: number }) => void) | null;
  send(data: unknown): void;
  close(): void;
}
export interface CaptureNodeLike {
  port: { onmessage: ((e: { data: { pcm: ArrayBuffer; rms: number } }) => void) | null };
  connect(to?: unknown): void;
  disconnect(): void;
}
export interface AudioContextLike {
  state: string;
  resume(): Promise<unknown>;
  suspend(): Promise<unknown>;
  createMediaStreamSource(stream: StreamLike): { connect(to: unknown): void; disconnect(): void };
}

export interface DictationEnv {
  /** The warm token. */
  mint(): Promise<MintResult>;
  /** A token that skips the cache: the one reconnect after a refused socket. */
  mintFresh(): Promise<MintResult>;
  /** Warms the next run's token. */
  refresh(): void;
  getUserMedia(): Promise<StreamLike>;
  /** The one persistent context; the engine asks once and keeps it. */
  audioContext(): AudioContextLike;
  workletNode(ctx: AudioContextLike): Promise<CaptureNodeLike>;
  openSocket(url: string, protocols: string[]): SocketLike;
}

export interface DictationHooks {
  /** The finished transcript of one run, called once, never empty. */
  append(text: string): void;
  onPhase(phase: DictationPhase): void;
  onLevel(level: number): void;
  onError(message: string): void;
  onKeyMissing(): void;
  /** The finals heard so far in the run, joined: shown live (the phone's transcript); the field gets them once, at the end. */
  onTranscript?(text: string): void;
}

export interface DictationEngine {
  /** Resolves once the socket is created (or the run ended early). */
  start(): Promise<void>;
  /** Ends the run and appends what was heard. */
  stop(): void;
  /** Ends the run and drops what was heard. */
  cancel(): void;
  phase(): DictationPhase;
}

export function createDictationEngine(env: DictationEnv, hooks: DictationHooks): DictationEngine {
  let generation = 0;
  let phase: DictationPhase = "idle";
  let ctx: AudioContextLike | null = null;
  let pendingSuspend: Promise<unknown> | null = null;
  // One run's state; replaced at every start.
  let run: {
    stream: StreamLike | null;
    node: CaptureNodeLike | null;
    source: { disconnect(): void } | null;
    socket: SocketLike | null;
    open: boolean;
    frames: ArrayBuffer[];
    finals: string[];
    reconnected: boolean;
    micOff: boolean;
    timer: ReturnType<typeof setTimeout> | null;
  } = blankRun();

  function blankRun() {
    return {
      stream: null,
      node: null,
      source: null,
      socket: null,
      open: false,
      frames: [],
      finals: [],
      reconnected: false,
      micOff: false,
      timer: null,
    } as typeof run;
  }
  const setPhase = (p: DictationPhase) => {
    phase = p;
    hooks.onPhase(p);
  };

  /** The mic dies first: tracks stopped, graph disconnected, context suspended. */
  function micOff() {
    if (run.micOff) return;
    run.micOff = true;
    if (run.node) run.node.port.onmessage = null;
    run.source?.disconnect();
    run.node?.disconnect();
    run.stream?.getTracks().forEach((t) => t.stop());
    if (ctx && ctx.state !== "suspended") pendingSuspend = ctx.suspend().catch(() => {});
    hooks.onLevel(0);
  }

  function end(gen: number, keep: boolean) {
    if (gen !== generation || phase === "idle") return;
    generation++;
    micOff();
    if (run.timer) clearTimeout(run.timer);
    const { socket, finals } = run;
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = null;
      try {
        socket.close();
      } catch {
        /* already closed */
      }
    }
    run = blankRun();
    setPhase("idle");
    if (keep && finals.length > 0) hooks.append(finals.join(" "));
    env.refresh();
  }

  function connect(gen: number, token: string) {
    const socket = env.openSocket(LISTEN_URL, ["bearer", token]);
    run.socket = socket;
    run.open = false;
    socket.onopen = () => {
      if (gen !== generation) return;
      run.open = true;
      for (const f of run.frames) socket.send(f);
      run.frames = [];
      if (phase === "connecting") setPhase("recording");
    };
    socket.onmessage = (e) => {
      if (gen !== generation) return;
      try {
        const m = JSON.parse(e.data) as { type?: string; is_final?: boolean; channel?: { alternatives?: { transcript?: string }[] } };
        const text = m.channel?.alternatives?.[0]?.transcript?.trim();
        if (m.type === "Results" && m.is_final && text) {
          run.finals.push(text);
          hooks.onTranscript?.(run.finals.join(" "));
        }
      } catch {
        /* not a result frame */
      }
    };
    socket.onclose = (e) => {
      if (gen !== generation) return;
      if (phase === "stopping") return end(gen, true);
      // One reconnect with a fresh token, then the run ends with what it has.
      if (!run.reconnected && !run.micOff) {
        run.reconnected = true;
        void env.mintFresh().then(
          (r) => {
            if (gen !== generation) return;
            if (r.state === "ok") connect(gen, r.token);
            else {
              hooks.onError("Deepgram reconnect failed");
              end(gen, true);
            }
          },
          () => {
            if (gen !== generation) return;
            hooks.onError("Deepgram reconnect failed");
            end(gen, true);
          },
        );
        return;
      }
      hooks.onError(`Deepgram connection lost (${e.code})`);
      end(gen, true);
    };
  }

  async function start(): Promise<void> {
    if (phase !== "idle") return;
    const gen = ++generation;
    run = blankRun();
    setPhase("connecting");
    // Token and microphone are fetched in parallel.
    const [tok, mic] = await Promise.allSettled([env.mint(), env.getUserMedia()]);
    if (gen !== generation) {
      if (mic.status === "fulfilled") mic.value.getTracks().forEach((t) => t.stop());
      return;
    }
    if (mic.status === "fulfilled") run.stream = mic.value;
    if (tok.status === "fulfilled" && tok.value.state === "not_configured") {
      micOff();
      hooks.onKeyMissing();
      return end(gen, false);
    }
    if (mic.status === "rejected") {
      hooks.onError("Microphone permission denied");
      return end(gen, false);
    }
    if (tok.status === "rejected" || tok.value.state !== "ok") {
      hooks.onError("Dictation token unavailable");
      return end(gen, false);
    }
    const token = tok.value.token;
    try {
      ctx ??= env.audioContext();
      await pendingSuspend;
      if (gen !== generation) return;
      await ctx.resume();
      const node = await env.workletNode(ctx);
      if (gen !== generation) {
        node.disconnect();
        return;
      }
      const source = ctx.createMediaStreamSource(run.stream!);
      source.connect(node);
      run.node = node;
      run.source = source;
      node.port.onmessage = (e) => {
        if (gen !== generation) return;
        hooks.onLevel(rmsToLevel(e.data.rms));
        if (run.open && run.socket) return void run.socket.send(e.data.pcm);
        run.frames.push(e.data.pcm);
        if (run.frames.length > MAX_BUFFERED_FRAMES) run.frames.shift();
      };
      connect(gen, token);
    } catch {
      if (gen !== generation) return;
      hooks.onError("Microphone permission denied");
      end(gen, false);
    }
  }

  return {
    start,
    stop() {
      if (phase !== "recording" && phase !== "connecting") return;
      const gen = generation;
      if (!run.socket || !run.open) return end(gen, true);
      setPhase("stopping");
      micOff();
      run.socket.send(JSON.stringify({ type: "CloseStream" }));
      run.timer = setTimeout(() => end(gen, true), SAFETY_CLOSE_MS);
    },
    cancel() {
      end(generation, false);
    },
    phase: () => phase,
  };
}

const WORKLET = `class P extends AudioWorkletProcessor{constructor(){super();this.b=new Int16Array(2048);this.n=0;this.s=0}process(i){const c=i[0][0];if(!c)return true;for(let k=0;k<c.length;k++){const v=Math.max(-1,Math.min(1,c[k]));this.b[this.n++]=v*32767;this.s+=v*v;if(this.n===2048){this.port.postMessage({pcm:this.b.buffer,rms:Math.sqrt(this.s/2048)},[this.b.buffer]);this.b=new Int16Array(2048);this.n=0;this.s=0}}return true}}registerProcessor("wp-pcm",P)`;

/** The real browser pieces. `mint` and `mintFresh` come from the SDK client. */
export function createBrowserEnv(tokens: { mint(): Promise<MintResult>; mintFresh(): Promise<MintResult>; refresh(): void }): DictationEnv {
  const loaded = new WeakSet<object>();
  return {
    ...tokens,
    getUserMedia: () => navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }),
    audioContext: () => new AudioContext({ sampleRate: 16000 }) as unknown as AudioContextLike,
    workletNode: async (c) => {
      const real = c as unknown as AudioContext;
      if (!loaded.has(real)) {
        const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
        try {
          await real.audioWorklet.addModule(url);
        } finally {
          URL.revokeObjectURL(url);
        }
        loaded.add(real);
      }
      return new AudioWorkletNode(real, "wp-pcm") as unknown as CaptureNodeLike;
    },
    openSocket: (url, protocols) => new WebSocket(url, protocols) as unknown as SocketLike,
  };
}
