// wolfpack-test: no-cache
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { readArgs } from "./run.js";

const unit = readFileSync(path.join(import.meta.dirname, "../systemd/wolfpack-helper.service"), "utf8");

it("the service unit requires and orders the confirmation socket", () => {
  for (const key of ["Requires", "After", "Sockets"]) expect(unit.split("\n")).toContain(`${key}=wolfpack-helper-confirm.socket`);
});

const socket = readFileSync(path.join(import.meta.dirname, "../systemd/wolfpack-helper-confirm.socket"), "utf8");

it("the confirmation socket is for root only", () => {
  for (const line of ["ListenStream=/run/wolfpack-helper-confirm.sock", "SocketUser=root", "SocketGroup=root", "SocketMode=0600"])
    expect(socket.split("\n")).toContain(line);
});

it("the service runs under its own user with its protections on", () => {
  for (const line of [
    "User=wolfpack-helper",
    "NoNewPrivileges=yes",
    "CapabilityBoundingSet=",
    "AmbientCapabilities=",
    "ProtectSystem=strict",
    "ProtectProc=invisible",
    "LimitCORE=0",
    "MemorySwapMax=0",
    "UMask=0077",
    "StateDirectoryMode=0700",
  ])
    expect(unit.split("\n")).toContain(line);
});

it("accepts the arguments the installed unit starts the helper with", () => {
  const words = /^ExecStart=(.+)$/m.exec(unit)![1]!.split(" ");
  const argv = words.slice(words.findIndex((word) => word.endsWith("/helper.mjs")) + 1);
  expect(readArgs(argv)).toMatchObject({ command: "serve", values: { "confirm-fd": "3" } });
});
