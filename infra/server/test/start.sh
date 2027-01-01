#!/bin/sh
# What systemd does on a real server, each time it starts.
set -e
# Left behind when the power failed.
rm -f /run/docker.pid /run/containerd/containerd.pid /run/docker/containerd/containerd.pid
mkdir -p /run/sshd /etc/docker
ssh-keygen -A
/usr/sbin/sshd
# The registry of the rehearsal has no certificate. Containers ask this server for names, and it asks the rehearsal.
echo '{ "bip": "10.99.0.1/24", "dns": ["10.99.0.1"], "insecure-registries": ["registry:5000"] }' >/etc/docker/daemon.json
dnsmasq --no-resolv --server=127.0.0.11
exec dind dockerd
