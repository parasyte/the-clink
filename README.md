# The Clanker Clink

Containerize [pi](https://pi.dev) and [llamAmpere](https://github.com/JakeATX/llamAmpere).


# Dependencies

- [Podman Desktop](https://podman-desktop.io/) or [Docker desktop](https://www.docker.com/products/docker-desktop/)
- [`just`](https://github.com/casey/just)


# Usage

## Configure `podman-machine`

> [!IMPORTANT]
> Podman users: do not skip this step! `podman-machine` requires the NVIDIA Container Toolkit to access to your GPU.

```bash
just install-nct
```


## Build all containers

Run within this project's working directory:

```bash
just build -v
```


## Source the `env` script into your shell

The `env` script contains the main `clink` function. Source it into your shell to make it available:

1. `just install` will install the `env` script and update your non-login shell's rc to source it automatically.
2. `source ~/.config/the-clink/env` to activate the-clink in your current shell. This will have to be done after updating the `env` script with `just install`.


## Starting the service

Install `podman-compose` through [Podman Desktop](https://podman-desktop.io/docs/compose/setting-up-compose) or manually by downloading [a release](https://github.com/docker/compose/releases).

Run within this project's working directory:

```bash
just up
```

`just up` accepts an optional engine name. The only engine currently available is `llamampere`, which is the default:

```bash
just up llamampere
```


## Stopping the service

When you are ready to stop the service, run within this project's working directory:

```bash
just down
```

`just swap <engine>` stops everything and starts a different engine.


## Running the benchmark

Run within this project's working directory with the service started:

```bash
just bench
```


## Running `pi`

After sourcing the `env` script into your shell and with the service started, run `pi` in *your project directory*. `pi` will be given access to all files in the current working directory.

```bash
clink
```

<kbd>Ctrl+D</kbd> will exit `pi` to a shell, and <kbd>Ctrl+D</kbd> from the shell will detach and delete the container. The shell allows use of the `pi` CLI and interacting with the container.


## Tailing inference engine logs

```bash
podman compose logs -f llamampere
```


## Tips

1. Typing `clink` is no fun. Create a shell alias for it. I called mine `cc`, for Clanker Clink 🤣!

    ```bash
    alias cc=clink
    ```

2. Running inference on an RTX 3090 or higher can use a lot of power needlessly. Consider power limiting the GPU:

    Run as Administrator in a Windows terminal:

    ```bash
    nvidia-smi -pl 290
    ```
