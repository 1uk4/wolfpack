import { createHubServer } from "@wolfpack/hubd";

const [dataDir, port] = process.argv.slice(2);
const hub = await createHubServer({ dataDir, port: Number(port), authPollMs: 30, curator: { enabled: false }, sendRetryMs: 200 });
console.log(`hub: serving ${hub.url}`);
const stop = () => void hub.close().finally(() => process.exit(0));
process.on("SIGTERM", stop);
process.stdin.on("end", stop).resume();
