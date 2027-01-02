export const LIB = "/usr/local/lib/wolfpack-helper";
export const UNITS = "/etc/systemd/system";
export const ETC = "/etc/wolfpack-helper";
export const STATE = "/var/lib/wolfpack-helper";
export const WORK = "/var/lib/wolfpack-helper-install";
export const HUB_REFUSED = "hub-refused";
export const HUB_BEHIND = "hub-behind";
export const RUN = "/run/wolfpack-helper";
export const HELPER_USER = "wolfpack-helper";
export const SOCKET_UNIT = "wolfpack-helper-confirm.socket";
export const UNIT_FILES = ["wolfpack-helper.service", SOCKET_UNIT];
export const CONFIRM = "confirm.mjs";
export const CONFIRM_SOCKET = "/run/wolfpack-helper-confirm.sock";
export const CODE_FILES = ["helper.mjs", "install.mjs", CONFIRM];
export const CURRENT_FILES = [...CODE_FILES, "node"];
export const LAUNCHER = `${LIB}/confirm`;
export const LAUNCHER_TEXT = `#!/bin/sh
exec /usr/bin/env -i TERM="\${TERM:-dumb}" PATH=/usr/sbin:/usr/bin:/sbin:/bin ${LIB}/node ${LIB}/${CONFIRM} "$@"
`;
export const DROP_IN = `${UNITS}/wolfpack-helper.service.d`;
export const INSTALL_LOCK = "/run/wolfpack-helper-install.lock";
export const SUMS = "SHA256SUMS";
