/** Seam: src/systems/thread/model/dictation: the engine against a fake microphone, audio context and socket. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { appendTranscript, createDictationEngine, MAX_BUFFERED_FRAMES, METER_CELLS, pushLevel, rmsToLevel, type DictationEnv } from "./dictation.ts";

const tick = () => new Promise((r) => setTimeout(r, 5));

function fakeEnv(mint: DictationEnv["mint"] = async () => ({ state: "ok", token: "t1" })) {
  const log = {
    tracksStopped: 0,
    suspends: 0,
    resumes: 0,
    sockets: [] as FakeSocket[],
    minted: 0,
    appended: [] as string[],
    phases: [] as string[],
    keyMissing: 0,
    urls: [] as string[],
    heard: [] as string[],
  };
  class FakeSocket {
    sent: unknown[] = [];
    onopen: (() => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    onclose: ((e: { code: number }) => void) | null = null;
    opened = false;
    send(d: unknown) {
      this.sent.push(d);
    }
    close() {
      this.onclose?.({ code: 1000 });
    }
    open() {
      this.opened = true;
      this.onopen?.();
    }
    final(text: string) {
      this.onmessage?.({ data: JSON.stringify({ type: "Results", is_final: true, channel: { alternatives: [{ transcript: text }] } }) });
    }
  }
  let port: { onmessage: ((e: { data: { pcm: ArrayBuffer; rms: number } }) => void) | null } = { onmessage: null };
  const env: DictationEnv = {
    mint: (...a) => {
      log.minted++;
      return mint(...a);
    },
    mintFresh: async () => ({ state: "ok", token: "fresh" }),
    refresh: () => {},
    getUserMedia: async () => ({
      getTracks: () => [
        {
          stop: () => {
            log.tracksStopped++;
          },
        },
      ],
    }),
    audioContext: () => ({
      state: "suspended",
      resume: async function (this: { state: string }) {
        log.resumes++;
        this.state = "running";
      },
      suspend: async function (this: { state: string }) {
        log.suspends++;
        this.state = "suspended";
      },
      createMediaStreamSource: () => ({ connect: () => {}, disconnect: () => {} }),
    }),
    workletNode: async () => {
      port = { onmessage: null };
      return { port, connect: () => {}, disconnect: () => {} };
    },
    openSocket: (url) => {
      log.urls.push(url);
      const s = new FakeSocket();
      log.sockets.push(s);
      return s;
    },
  };
  const frame = (rms = 0.1) => port.onmessage?.({ data: { pcm: new ArrayBuffer(8), rms } });
  const engine = createDictationEngine(env, {
    append: (t) => log.appended.push(t),
    onPhase: (p) => log.phases.push(p),
    onLevel: () => {},
    onError: () => {},
    onKeyMissing: () => {
      log.keyMissing++;
    },
    onTranscript: (t) => log.heard.push(t),
  });
  return { engine, log, frame };
}

describe("appendTranscript", () => {
  it("joins with one space, no space before punctuation or after whitespace", () => {
    assert.equal(appendTranscript("", "hello"), "hello");
    assert.equal(appendTranscript("hello", "world"), "hello world");
    assert.equal(appendTranscript("hello\n", "world"), "hello\nworld");
    assert.equal(appendTranscript("hello ", "world"), "hello world");
    assert.equal(appendTranscript("hello", ", world"), "hello, world");
    assert.equal(appendTranscript("hello", ""), "hello");
  });
});

describe("level meter", () => {
  it("maps −50 dB and below to 0, −10 dB and above to 1, and dB linearly between", () => {
    assert.equal(rmsToLevel(0), 0);
    assert.equal(rmsToLevel(10 ** (-60 / 20)), 0);
    assert.equal(rmsToLevel(10 ** (-10 / 20)), 1);
    assert.equal(rmsToLevel(1), 1);
    assert.ok(Math.abs(rmsToLevel(10 ** (-30 / 20)) - 0.5) < 1e-9);
  });
});

describe("meter history", () => {
  it("keeps the last 48 samples, the newest on the right, shifting the oldest out", () => {
    assert.equal(METER_CELLS, 48);
    let ring: number[] = new Array(METER_CELLS).fill(0);
    for (let i = 1; i <= 50; i++) ring = pushLevel(ring, i / 100);
    assert.equal(ring.length, 48);
    assert.equal(ring[0], 0.03);
    assert.equal(ring[47], 0.5);
  });
});

describe("dictation engine", () => {
  it("opens the Deepgram nova-3 socket, joins finals once at stop, and suspends the audio context", async () => {
    const t = fakeEnv();
    await t.engine.start();
    await tick();
    const s = t.log.sockets[0]!;
    assert.match(t.log.urls[0]!, /^wss:\/\/api\.deepgram\.com\/v1\/listen\?.*model=nova-3.*encoding=linear16.*sample_rate=16000.*endpointing=300/);
    s.open();
    s.final("hello");
    s.final("world.");
    // The finals so far are shown live (the phone's transcript area) while the field itself waits for the run's end.
    assert.deepEqual(t.log.heard, ["hello", "hello world."]);
    assert.deepEqual(t.log.appended, []);
    t.engine.stop();
    assert.equal(t.log.tracksStopped, 1);
    assert.equal(t.log.suspends, 1);
    assert.deepEqual(s.sent.at(-1), JSON.stringify({ type: "CloseStream" }));
    s.close();
    assert.deepEqual(t.log.appended, ["hello world."]);
    assert.equal(t.log.phases.at(-1), "idle");
  });

  it("a cancelled run that was still minting is a no-op when the mint lands", async () => {
    let release: (v: { state: "ok"; token: string }) => void = () => {};
    const t = fakeEnv(
      () =>
        new Promise((r) => {
          release = r;
        }),
    );
    const started = t.engine.start();
    t.engine.cancel();
    release({ state: "ok", token: "late" });
    await started;
    await tick();
    assert.equal(t.log.sockets.length, 0);
    assert.deepEqual(t.log.appended, []);
    assert.equal(t.log.phases.at(-1), "idle");
  });

  it("a stale run's socket cannot write into the next run", async () => {
    const t = fakeEnv();
    await t.engine.start();
    await tick();
    const old = t.log.sockets[0]!;
    old.open();
    t.engine.cancel();
    await t.engine.start();
    await tick();
    t.log.sockets[1]!.open();
    old.final("ghost");
    t.log.sockets[1]!.final("real");
    t.engine.stop();
    t.log.sockets[1]!.close();
    assert.deepEqual(t.log.appended, ["real"]);
  });

  it("buffers frames captured before the socket opens, drops the oldest past the cap, and flushes on open", async () => {
    const t = fakeEnv();
    await t.engine.start();
    await tick();
    const s = t.log.sockets[0]!;
    for (let i = 0; i < MAX_BUFFERED_FRAMES + 5; i++) t.frame();
    assert.equal(s.sent.length, 0);
    s.open();
    assert.equal(s.sent.length, MAX_BUFFERED_FRAMES);
  });

  it("without a key it reports keyMissing and never opens the mic or a socket", async () => {
    const t = fakeEnv(async () => ({ state: "not_configured" }));
    await t.engine.start();
    await tick();
    assert.equal(t.log.keyMissing, 1);
    assert.equal(t.log.sockets.length, 0);
    assert.equal(t.log.tracksStopped, 1);
    assert.equal(t.log.phases.at(-1), "idle");
  });

  it("cancel discards the transcript", async () => {
    const t = fakeEnv();
    await t.engine.start();
    await tick();
    t.log.sockets[0]!.open();
    t.log.sockets[0]!.final("secret");
    t.engine.cancel();
    assert.deepEqual(t.log.appended, []);
  });
});
