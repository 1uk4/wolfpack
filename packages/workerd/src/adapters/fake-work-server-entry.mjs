import { writeFileSync } from "node:fs";
// Test double for the hubd `work-server` entry: behaviour chosen by the FAKE_MODE env var.
const mode = process.env.FAKE_MODE ?? "ok";
if (mode === "error") {
  console.log(JSON.stringify({ error: { code: "WRITER_LOCKED", message: "already has a writer" } }));
  process.exit(1);
}
if (mode === "crash") {
  console.error("boom: cannot open ledger");
  process.exit(3);
}
if (mode === "hang") setInterval(() => {}, 1000);
else {
  console.log(JSON.stringify({ url: "http://127.0.0.1:1", token: "tok", pid: process.pid }));
  process.stdin.resume();
  process.stdin.on("close", () => {
    if (process.env.FAKE_MARKER) writeFileSync(process.env.FAKE_MARKER, "closed");
    process.exit(0);
  });
}
