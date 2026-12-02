/**
 * @wolfpack/cli — pack management CLI.
 *
 * Commands:
 *   wolfpack machine add <name> --ip <ip>   Bootstrap a VPS
 *   wolfpack machine ls                   Show registered hosts
 *   wolfpack machine status [name]          Health of a host
 *
 *   wolfpack wolf add <name> [machine] Create a wolf
 *   wolfpack wolf ls                        Show all wolves
 *   wolfpack wolf status <wolf>      Wolf status
 *   wolfpack wolf logs <wolf> [-f]   Wolf logs
 *   wolfpack wolf restart <wolf>     Restart wolf
 *   wolfpack wolf set <wolf> --set k=v     Update wolf config
 */

export { hostAdd } from "./commands/host-add.js";
export { hostList } from "./commands/host-list.js";
export { hostStatus } from "./commands/host-status.js";
export { wolfAdd } from "./commands/wolf-add.js";
export { wolfList } from "./commands/wolf-list.js";
export { wolfStatus } from "./commands/wolf-status.js";
export { wolfLogs } from "./commands/wolf-logs.js";
export { wolfRestart } from "./commands/wolf-restart.js";
export { wolfConfig } from "./commands/wolf-config.js";
