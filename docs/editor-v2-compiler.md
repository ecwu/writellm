# Provision the offline Editor V2 compiler

The compiler uses a fresh rootless Podman container for each run. Rootless Podman runs without administrator privileges.
The host must provide Linux x64 or arm64, `/usr/bin/podman`, crun, and a user systemd session.
Enable cgroup v2 with memory and process controls delegated to that session.
Use a kernel and container security policy that allow Landlock to restrict executable access.

## Prepare the image

1. Copy `Containerfile`, `runner.py`, `requirements.txt`, and `fonts.conf` from [the compiler resources](../resources/editor-v2/) into a staging directory.
2. Download the matching Tectonic 0.17.0 Linux musl archive from the [upstream release](https://github.com/tectonic-typesetting/tectonic/releases/tag/tectonic%400.17.0).
3. Compare the archive's SHA-256 digest with the table below. Extract the `tectonic` executable into staging.
4. Place the reviewed Tectonic bundle at `bundle.zip` in staging. Include its `SHA256SUM`, ctexart dependencies, Fandol fonts, and Latin Modern fonts.
5. Put the `pypdf` wheel named by `requirements.txt` in the `wheels` subdirectory of staging.
6. Import the reviewed Python 3.13 base image into local Podman storage. Record its full digest.
7. Build the image from staging without network access.

| Linux architecture | Tectonic archive SHA-256 |
| --- | --- |
| x64 | `8533d07f9ccbd7a65824b9e0459041bca34af1eb33daba48f59215593753a3b7` |
| arm64 | `b10954a95404f3ab2328d2fa59a5ebab8e657f893fab096f98be8db7c0c979b8` |

Set `PYTHON_IMAGE` to the approved digest reference for the local base image.

```sh
podman build --network=none --pull=never --build-arg PYTHON_IMAGE="$PYTHON_IMAGE" \
  -f Containerfile -t localhost/writellm-editor-v2:qualified .
podman image inspect --format '{{.Id}}' localhost/writellm-editor-v2:qualified
podman save --format oci-archive -o editor-v2-compiler.oci localhost/writellm-editor-v2:qualified
```

Record the bundle digest, base image digest, image ID, dependency inventory, and licenses with the release.
Qualify the exact image and host policy with the [ADR 098 scenarios](adrs/098-editor-v2-rendering.md#verification-and-release).
Test with an empty cache and networking disabled. Include Chinese text, equations, figures, references, and a long manuscript.

## Sign and install

Create a UTF-8 `manifest.json` with the exact fields below. Set `arch` to `x64` or `arm64`.
Replace `sha256:<image-id>` with the full image ID from Podman. Set each file digest to its lowercase SHA-256 value from staging.

```json
{
  "protocol": 1,
  "engine": "tectonic@0.17.0",
  "profile": "ctexart-fandol-v1",
  "arch": "x64",
  "image": "sha256:<image-id>",
  "files": {
    "runner.py": "<file-sha256>",
    "tectonic": "<file-sha256>",
    "bundle.zip": "<file-sha256>",
    "fonts.conf": "<file-sha256>"
  }
}
```

Sign the exact manifest bytes with the release Ed25519 key. Keep the private key on the signing host.

```sh
openssl pkeyutl -sign -inkey release.key -rawin -in manifest.json -out manifest.sig
openssl pkey -in release.key -pubout -out release.pub
```

Install the independently authenticated public key as `release.pub` in `/usr/share/writellm/editor-v2`.
Install `manifest.json`, `manifest.sig`, and the reviewed `containers.conf` in that directory.
Create an empty `hooks` subdirectory. Restore regular files and directories owned by root, with read access for the app user.
If a parent directory permits group or public writes, correct its permissions before provisioning the compiler.

As the desktop user, import the archive with `podman load -i editor-v2-compiler.oci`.
Compare the full local image ID with the signed manifest. Restart WriteLLM after changing compiler provisioning.

## Runtime limits

Each run uses a read-only image, an isolated network, and a private temporary filesystem. The compiler accepts up to 48 MiB and 512 snapshot entries.
The temporary filesystem allows 160 MiB and 2,048 inodes. An inode represents a file or directory.
The container allows 768 MiB of memory with no swap and up to 16 processes and threads in total.
Tectonic runs up to four passes in 21 seconds. The container has its own 25-second deadline.
The runner checks that intermediate files stabilize, parses the final diagnostics, and validates the PDF and location map.

The native Windows and macOS apps cannot start this Linux isolation backend. On Windows, the app needs a qualified native launcher or a qualified guest boundary that denies host mounts and networking, enforces resource limits, and terminates the full process tree.
Installing Tectonic or WSL alone leaves that boundary unqualified. Source recovery remains available when the compiler is unavailable.
