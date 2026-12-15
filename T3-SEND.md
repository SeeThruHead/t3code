# t3-send

`t3-send` is this fork's `t3` CLI, installed beside the official one on STHDEV for a single job: `t3 thread send --mode <queue|auto|steer>`. The official v0.1.15 `t3` always queues, so a message waits behind whatever turn is running. `t3-send` defaults to `--mode auto`, which steers a running turn and starts an idle thread. This fork's server never queues an agent's message: it treats `--mode queue` as `auto` too. If a server refuses the requested mode, `t3-send` says so on stderr and queues the message instead.

It is a client only. It talks to the live T3 server (the official `t3` running as `t3code.service`) exactly as the official CLI does, through the same `~/.t3` state, and it never replaces or restarts that server.

sth-fold's voice bridge uses it:

```sh
t3-send thread send --mode auto <thread> - < note.txt
```

## Layout

- `~/.local/bin/t3-send` runs `~/.local/share/t3-send/current/t3`.
- `~/.local/share/t3-send/<commit>/` holds the executable, plus `node_modules/` and `lib/` copied from the official runtime of the same version (`~/.t3/runtime/versions/<version>/`).
- `current` points at the installed commit.

## Rebuild

From this branch's checkout, with Vite+ on `PATH`:

```sh
vp i
cd apps/server
vp env exec --node 26.14.0 vp run build:exe
```

The build insists on the exact Node version in the root `package.json` (`engines.node`).

Then install it, with `<commit>` as the short commit and `<version>` as the matching official runtime:

```sh
mkdir -p ~/.local/share/t3-send/<commit>
cp apps/server/dist-exe/t3 ~/.local/share/t3-send/<commit>/t3
cp -a ~/.t3/runtime/versions/<version>/node_modules ~/.t3/runtime/versions/<version>/lib ~/.local/share/t3-send/<commit>/
ln -sfn <commit> ~/.local/share/t3-send/current
```

When the official T3 updates, rebase this branch onto the new release tag, rebuild, and copy `node_modules/` and `lib/` from the new version's runtime.
