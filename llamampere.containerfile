FROM ubuntu:26.04

# Install Dependencies
RUN apt-get update && \
    apt-get upgrade -y && \
    apt-get install -y --no-install-recommends \
        ca-certificates curl tar xz-utils && \
    apt-get clean && \
    rm -rf /var/lib/apt/lists/*

# Create an unprivileged user
RUN useradd --create-home --shell /bin/bash user && \
    mkdir -p /models && \
    chown user:user /models

# Install llamAmpere
ARG LLAMAMPERE_VERSION=v0.9.2.3
RUN TARBALL="llamampere-${LLAMAMPERE_VERSION}-linux-x86_64-cuda12-server.tar" && \
    curl --proto '=https' --tlsv1.2 -fsSL -o "/tmp/$TARBALL" \
        "https://github.com/JakeATX/llamAmpere/releases/download/${LLAMAMPERE_VERSION}/$TARBALL" && \
    curl --proto '=https' --tlsv1.2 -fsSL -o "/tmp/$TARBALL.sha256" \
        "https://github.com/JakeATX/llamAmpere/releases/download/${LLAMAMPERE_VERSION}/$TARBALL.sha256" && \
    (cd /tmp && sha256sum -c "$TARBALL.sha256") && \
    mkdir -p /opt/llamampere && \
    tar -xf "/tmp/$TARBALL" -C /opt/llamampere && \
    BIN="$(find /opt/llamampere -type f -name llama-server | head -1)" && \
    test -n "$BIN" && \
    ln -s "$BIN" /usr/local/bin/llama-server && \
    rm -rf /tmp/*

# Run as an unprivileged user
USER user
WORKDIR /home/user
RUN mkdir -p /home/user/.config/llama.cpp

# Copy configuration
COPY --chown=user:user llamampere-env/config.ini /home/user/.config/llama.cpp/config.ini

CMD ["/usr/local/bin/llama-server", "--preset", "24dense", "--models-preset", "/home/user/.config/llama.cpp/config.ini"]
