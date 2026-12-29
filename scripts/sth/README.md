# Running this fork on Shane's machines

This fork's `main` is an upstream release tag (now `v0.1.17`) plus Shane's own commits, kept linear. It stays on a release tag, not upstream `main`, so the official runtime of the same version can always take over the same `~/.t3` database again, and the installed desktop app (which supplies the desktop bridge) matches the fork's frontend. Moving to a newer upstream release means rebasing `main` onto that tag.

The same tag runs everywhere: STHDEV (Linux x64, background service under systemd) and the Macs (macOS arm64, the desktop app). Each machine builds it for itself: STHDEV with `release.sh` and `switch.sh`, a Mac with `desktop-release.sh` and `desktop-switch.sh` (below). A Mac also builds `release.sh` for the `t3` CLI.

The web app is built with the Crew plugin (`SeeThruHead/t3code-crew`) cloned into `apps/web/plugins/crew` at the commit in `crew.ref`. To ship a Crew change, put its full commit hash in `crew.ref` on `main`, then release and switch to a new tag. Building `apps/web` in a clone does not change an app that runs the fork's desktop build.

## Release: tag, build, install

```sh
scripts/sth/release.sh v0.1.17-sth.1
```

1. Tags `origin/main` with the tag and pushes it, unless origin already has the tag.
2. Clones the tag into `~/.local/share/t3-fork/build/<tag>/src`, clones Crew at `crew.ref`, runs `vp i`, stamps the version, and builds as upstream's release workflow does: `vp run --filter t3 build` (web client and server bundle), the Rust resource monitor for this host, `build:exe` on Node 26.14.0, then `scripts/build-cli-archive.ts`.
3. Runs upstream's `scripts/smoke-cli-archive.ts` on a throwaway home under `~/tmp/t3-fork-smoke`.
4. Extracts the archive into `~/.local/share/t3-fork/versions/<tag>/`, the same layout as `~/.t3/runtime/versions/<version>/` (`t3`, `client/`, `lib/`, `node_modules/`, `resource-monitor/`). It never writes inside `~/.t3`.
5. Checks the install: `t3 --version`, `t3 thread send --help` offers `--mode`, and `client/` holds Crew code.

Tag `v0.1.17-sth.N` reports the version `0.1.17+sth.N`. The `+` part is semver build metadata, so T3's version checks see it as stable 0.1.17, the same as the desktop and phone apps.

On Linux the archive script expects an Ubuntu host. On Arch the build puts `shims/dpkg-query` on `PATH`, which answers its two libatomic questions from pacman, and it needs `patchelf` (`brew install patchelf`). On macOS the binary is signed ad hoc.

## The desktop app on a Mac

A Mac runs T3 as the desktop app `/Applications/T3 Code (Beta).app`, whose backend (the server) is bundled inside the app. No background service runs there, so `switch.sh` does not apply, and a service on the same `~/.t3` would fight the app for it. The Mac instead runs the fork's own desktop build, whose bundled backend is the fork server.

```sh
scripts/sth/desktop-release.sh v0.1.17-sth.5
scripts/sth/desktop-switch.sh v0.1.17-sth.5
scripts/sth/desktop-rollback.sh
```

`desktop-release.sh` (macOS arm64 only) shares the checkout, Crew clone, `connect.env`, `vp i` and version stamp with `release.sh` (`build-common.sh`), reusing `~/.local/share/t3-fork/build/<tag>/src` when `release.sh` already made it. Then, as upstream's release workflows do: `vp run build:desktop:bundle`, the resource monitor, and `scripts/build-desktop-artifact.ts --platform mac --target dir --skip-build`. It signs the app ad hoc and installs it to `~/.local/share/t3-fork/desktop/<tag>/T3 Code (Beta).app`. Long builds run under `launchctl submit` when started through `sth-seat run`, which kills its children after 90 seconds.

The app keeps the official name and bundle id (`com.t3tools.t3code`), so it uses the same `~/.t3` and `~/Library/Application Support/t3code-v2`, and threads carry over. Its version is `0.1.17+sth.N`.

Auto-update is off: the build has no `GITHUB_REPOSITORY` or `T3CODE_DESKTOP_UPDATE_REPOSITORY`, so electron-builder writes no `app-update.yml` and the app reports "no update feed is configured". The official build can never replace it; a new fork version is a new `desktop-release.sh` and `desktop-switch.sh`.

`desktop-switch.sh` waits until no turn is running (`orchestration_v2_projection_runs` in `statev2.sqlite`), quits the app (`quit app`, then `TERM`), moves the official app to `~/.local/share/t3-fork/backup/T3 Code (Beta).app` (or deletes an older fork app), copies the fork app into `/Applications`, launches it, and checks that `~/.t3/userdata/server-runtime.json` is rewritten by a backend running from the app and reports the fork's version. `desktop-rollback.sh` does the same in reverse with the saved official app and checks for the official version.

Because the fork app is signed ad hoc, macOS treats it as a different app: the first launch may ask once for the login keychain password to read "T3 Code Safe Storage" (choose Always Allow), and privacy permissions granted to the official app (microphone, screen recording, automation) are asked for again.

## The official desktop app's frontend

Where the desktop app stays the official build (a machine on `switch.sh` with the app as a client), point it at the fork's web client with **View → Use Custom Frontend…** and the folder `~/.local/share/t3-fork/versions/<tag>/client`. After switching to a new tag, choose the new tag's folder.

## Switch and roll back

```sh
scripts/sth/switch.sh v0.1.17-sth.1
scripts/sth/rollback.sh
```

`switch.sh` saves the official `~/.local/bin/t3` to `~/.local/share/t3-fork/backup/t3.wrapper.official`, points the wrapper at the fork, and makes the background service run `<install>/t3 serve` with `T3CODE_LAN=true`:

- Linux: adds the drop-in `~/.config/systemd/user/t3code.service.d/50-t3-fork.conf`, reloads systemd and restarts the unit.
- macOS: saves the official `~/Library/LaunchAgents/com.t3tools.t3code.service.plist` to `~/.local/share/t3-fork/backup/`, writes a fork plist (marked with the `T3_FORK_TAG` variable), and boots the job out and back in.

It then checks the service runs the fork's binary, `t3 --version` answers, the log says `Listening on`, and agent activity publishing reports enabled (exit 3 if it does not within three minutes).

`rollback.sh` restores the official unit (removes the drop-in, or puts back the saved plist) and the saved wrapper, restarts, and checks that the official launcher of `activeVersion` in `~/.t3/runtime/service-state.json` is running again.

### Why the fork runs `t3 serve`, not `__service-launcher`

The official unit runs `t3 __service-launcher`, which always starts the server from `~/.t3/runtime/versions/<activeVersion>/t3`, so the fork's launcher would still run the official server. A server under the launcher also deletes every runtime in `~/.t3/runtime/versions` except its own version and the unit's, which would delete the official runtime that rollback needs.

Running `t3 serve` directly avoids both, and turns off self-update: without the launcher the server reports no update capability, so an Update pressed in a client is refused. The launcher's other jobs are covered elsewhere: systemd (`Restart=always`) or launchd (`KeepAlive`) restarts the server and writes its output to `boot-service.log`, and `T3CODE_LAN=true` keeps it listening on the LAN, which the launcher otherwise turns on. In-app "restart the server" requests are unavailable while switched.

`t3 update`, `t3 up`, `t3 uninstall` and `t3 service install|uninstall` rewrite the unit, the wrapper and the runtimes, so the fork's wrapper refuses them. Roll back first.
