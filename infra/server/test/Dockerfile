# Two computers that exist only while a release is rehearsed. See rehearsal.ts.
FROM ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd AS base
RUN apt-get update && apt-get install --yes --no-install-recommends ca-certificates curl openssh-client && rm -rf /var/lib/apt/lists/*

# What somebody would rent: Ubuntu with Docker and SSH. Dnsmasq only answers the containers in place of the internet.
FROM base AS server
RUN apt-get update \
  && apt-get install --yes --no-install-recommends dnsmasq-base iptables openssh-server openssl sudo-rs \
  && rm -rf /var/lib/apt/lists/* /etc/ssh/ssh_host_*
COPY --from=docker:29-dind@sha256:2e5afaf0dca61bfd7da2939d4d446772b9fdcd2f9da0d18a4613d4a454dfb30c /usr/local/bin/ /usr/local/bin/
COPY --from=docker:29-dind@sha256:2e5afaf0dca61bfd7da2939d4d446772b9fdcd2f9da0d18a4613d4a454dfb30c /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/
COPY --chmod=755 start.sh /usr/local/bin/start.sh
VOLUME /var/lib/docker
CMD ["start.sh"]

# Everybody else: GitHub, which asks for deployments, and the people who use the product.
FROM base AS outside
RUN apt-get update && apt-get install --yes --no-install-recommends libatomic1 libstdc++6 && rm -rf /var/lib/apt/lists/*
COPY --from=node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e /usr/local/bin/node /usr/local/bin/
CMD ["sleep", "infinity"]
