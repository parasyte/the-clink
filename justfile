## The Clanker Clink automation system
##
## List available recipes with `just --list`

# Override the default container runtime (podman) with an environment variable named `CRUN`:
#
# ```
# export CRUN=docker
# just build
# ```
runtime := env_var_or_default('CRUN', 'podman')

project := 'the-clink'

# Inference engines known to this justfile (compose service names).
engines := 'llamampere'

# Build a single container.
[arg("verbose", short="v", value="true")]
_build name verbose="false" *device_flags:
    @echo "Building container '{{name}}'..."
    @{{runtime}} build {{device_flags}} --tag {{project}}-{{name}}:latest --file {{name}}.containerfile . \
        {{ if verbose == "true" { "" } else { f"> ./build/{{name}}-build.output" } }}
    @{{ if verbose == "true" { "" } else { f"echo 'Build output written to ./build/{{name}}-build.output'" } }}

# Build all containers.
[arg("verbose", short="v", value="true")]
build verbose="false": (_build "llamampere" verbose) (_build "pi" verbose) (_build "llama-benchy" verbose) (models)
    @echo "The Clanker Clink is ready"

# Install a shell function into your profile for running the pi container.
install:
    #!/usr/bin/env bash
    ENV_FILE="$HOME/.config/the-clink/env"
    COPIED="false"
    if [[ ! -r "$ENV_FILE" ]] || \
        [[ $(sha256sum "$PWD/env" | cut -d' ' -f1) != $(sha256sum "$ENV_FILE" | cut -d' ' -f1) ]]
    then
        echo "Copying env script to: $ENV_FILE"

        mkdir -p $(dirname "$ENV_FILE")
        cp "$PWD/env" "$ENV_FILE"
        COPIED="true"
    fi

    PROFILE="$HOME/.bashrc"
    if [[ -f "$PROFILE" ]] ; then
        if [[ -z $(grep "# Added by the-clink" "$PROFILE") ]] ; then
            echo "Updating profile: $PROFILE"

            # Note: Using single quotes so $HOME does not get evaluated.
            echo '' >>"$PROFILE"
            echo '# Added by the-clink' >>"$PROFILE"
            echo 'if [[ -f "$HOME/.config/the-clink/env" ]] ; then' >>"$PROFILE"
            echo '    source "$HOME/.config/the-clink/env"' >>"$PROFILE"
            echo 'fi' >>"$PROFILE"
        fi
    fi

    echo "The Clanker Clink has been installed to your default profile as 'clink'"

    if [[ "$COPIED" == "true" ]] ; then
        echo "To activate the-clink in the current shell:"
        echo "    source ~/.config/the-clink/env"
    fi

# Install the required NVIDIA Container Toolkit dependency.
install-nct:
    @podman machine ssh --username root \
        'curl -s -L https://nvidia.github.io/libnvidia-container/stable/rpm/nvidia-container-toolkit.repo | \
        tee /etc/yum.repos.d/nvidia-container-toolkit.repo && \
        yum install -y nvidia-container-toolkit && \
        nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml && \
        nvidia-ctk cdi list'

# Download the models.
models:
    #!/usr/bin/env bash
    set -euo pipefail
    RUNTIME="{{runtime}}"
    "$RUNTIME" volume create --ignore the-clink_models
    "$RUNTIME" run --rm --userns keep-id:uid=1001,gid=1001 --user 1001:1001 \
        --entrypoint bash --volume the-clink_models:/models \
        {{project}}-llamampere:latest \
        -c 'set -e;
            repos=(
                "unsloth/Qwen3.8-27B-GGUF:mmproj-BF16.gguf"
                "jakeatx/qwen3.8-27b-Swift1.5-Uncensored-ATX-AI4:qwen3.8-27b-Swift1.5-Uncensored-ATX-AI4.gguf"
            );
            for entry in "${repos[@]}"; do
                base="https://huggingface.co/${entry%%:*}/resolve/main";
                for f in ${entry#*:}; do
                    if curl --proto "=https" --tlsv1.2 -fSLC - -o "/models/$f" "$base/$f"; then
                        echo "fetched $f";
                    else
                        rc=$?;
                        if [ "$rc" -eq 33 ] && [ -s "/models/$f" ]; then
                            echo "$f already complete";
                        else
                            echo "download of $f failed (curl rc=$rc); re-run: just models (resumes)" >&2;
                            exit "$rc";
                        fi;
                    fi;
                done;
            done;
            ls -lh /models/'

# Verify the models exist.
_check_models:
    @{{runtime}} run --rm --volume the-clink_models:/models {{project}}-llamampere:latest \
        bash -c 'test -f /models/qwen3.8-27b-Swift1.5-Uncensored-ATX-AI4.gguf && test -f /models/mmproj-BF16.gguf && echo "model volume OK"' \
        || { echo "Model volume not seeded. Run: just models"; exit 1; }

# Bring up the services.
up engine='llamampere': (_check_models)
    @if ! echo "{{engines}}" | tr ' ' '\n' | grep -qx "{{engine}}"; then \
        echo "Unknown engine '{{engine}}'. Known: {{engines}}"; exit 1; \
    fi
    @echo "Starting engine '{{engine}}'..."
    @{{runtime}} compose --profile {{engine}} up --detach

# Tear down the services.
down engine='llamampere':
    @{{runtime}} compose --profile {{engine}} down

# Stop everything, then start a single engine.
swap engine='llamampere': down
    @if ! echo "{{engines}}" | tr ' ' '\n' | grep -qx "{{engine}}"; then \
        echo "Unknown engine '{{engine}}'. Known: {{engines}}"; exit 1; \
    fi
    @echo "Swapping to engine '{{engine}}'..."
    @just up {{engine}}

# Benchmark the engine.
bench:
    @{{runtime}} run --interactive --tty --rm {{project}}-llama-benchy:latest

# Remove all build artifacts.
clean:
    @rm -f ./build/*
