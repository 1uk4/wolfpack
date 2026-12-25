# Real systemd + polkit as PID 1 for the root update proof (docs/design/one-update-path-root-cutover.md). Run --privileged --cgroupns=host (see update-proof.sh).
FROM node:22-bookworm
ENV DEBIAN_FRONTEND=noninteractive container=docker
RUN apt-get update && apt-get install -y --no-install-recommends systemd systemd-sysv dbus polkitd pkexec iproute2 util-linux curl procps && rm -rf /var/lib/apt/lists/*
STOPSIGNAL SIGRTMIN+3
ENTRYPOINT ["/sbin/init"]
