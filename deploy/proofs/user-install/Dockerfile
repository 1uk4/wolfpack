# Real systemd as PID 1 plus the PAM module a systemd --user manager needs (libpam-systemd). Run privileged with --cgroupns=host (see proof.sh).
FROM node:22-bookworm
ENV DEBIAN_FRONTEND=noninteractive container=docker
RUN apt-get update && apt-get install -y --no-install-recommends systemd systemd-sysv dbus dbus-user-session libpam-systemd iproute2 util-linux curl procps && rm -rf /var/lib/apt/lists/*
STOPSIGNAL SIGRTMIN+3
ENTRYPOINT ["/sbin/init"]
