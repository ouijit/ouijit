# Local ouid on plain Node

Local ouid becomes what a remote machine runs: `dist-ouid/ouid.cjs` on Node, installed into a versioned directory and started by launchd. The app is only a client. Background: `local-ouid-study.md`.

## Layout

- The app ships `Contents/Resources/ouid/`, which holds:
  - the remote payload: ouid.cjs, CLI, better-sqlite3, koffi, holder, nono;
  - `Ouijit Server.app`, a background-only wrapper (`com.ouijit.ouid`, named "Ouijit Server"). Its executable is Node, fetched at build time, pinned by sha256, and re-signed with Ouijit's Developer ID.
- It installs to `<userData>/ouid/install/<version>/`, using a staged directory and an atomic swap.
  - It writes `version`, `runtime` and `generation` stamps, as on remote machines.
  - Old versions are kept while their ouid or holders still run.
  - Keying the directory by userData keeps dev and release apart, and keeps two copies of the app apart.
- The private plist sits beside the install and is started with `launchctl bootstrap gui/<uid>`.
  - Its label is keyed by userData. It sets `RunAtLoad false` and `KeepAlive SuccessfulExit=false`.
  - Start at login is opt-in, the same option as "start at boot" on a remote machine.

## Steps (all behind `OUIJIT_LOCAL_NODE` until step 5)

1. **Keychain backend for plain Node.** Security.framework through koffi, and never prompting. `linear:adopt-key` carries the one-time handoff: the app decrypts its safeStorage key, ouid stores the key, and the app deletes its own copy once ouid confirms.
2. **`ensureLocalInstall` / `uninstallLocal`.** Shares the staging, stamp and version-compare decisions with the ssh install. Upgrades restart through the drain (`ouid:restart`). Downgrades are refused, which shows the failure view.
3. **Packaging.** Forge adds the wrapper, signed Node and the payload, and drops the Background Helper bundle and the bundled plist. `smoke:ouid` runs ouid from the installed layout, and `smoke:update` rehearses ShipIt over it.
4. **App as client.** On launch it installs, bootstraps, then connects. It handles:
   - a stale runtime, by restarting through the drain;
   - a missing program after the app was deleted, by reinstalling on the next launch;
   - an interrupted install, by discarding the staging directory.
5. **Make it the default and delete the old path.** This removes:
   - Electron `--ouid` mode
   - SMAppService registration
   - the helper bundle
   - `--no-sandbox` / `OUID_SWITCHES`
   - the child fallback
   - the quit guard
   - `stopOuidForInstall`
   - the Electron-only crash-loop plumbing

## Migration from the installed build

On first launch the new app:

1. unregisters the old SMAppService item;
2. stops the old Electron ouid with SIGTERM, which leaves the holders running;
3. installs and bootstraps the Node ouid on the same userData;
4. lets the new ouid reattach the holders through their sockets;
5. hands over the Linear key.

The user does nothing beyond updating.

## Tests

- **Integration:**
  - install → upgrade with drain → refused downgrade → interrupted install → uninstall;
  - the Keychain round trip;
  - the key handoff at the ouid boundary.
- **e2e:** runs on the plain-Node ouid, including the launch-timing test.
- **Packaged:** `smoke:ouid` and `smoke:update` run against the new layout.
- One full gate at the end.

## Later Go server

Nothing here blocks one:
- The wire protocol (JSON lines, `GENERATION`) carries nothing Node-specific.
- The install, the stamps and the launchd job name a program argv, not Node.
- The holder is already C.

## Checked by the user on the installed build

macOS shows these only to a person, so they're confirmed after install, not in CI:

- **Background Items.** After the first launch, look for a "Background Items Added" notification. None is expected, because the job is bootstrapped on demand from a private plist. If one appears, note the name it shows. If start at login is switched on, it should list as "Ouijit" in System Settings → General → Login Items & Extensions.
- **Privacy prompts.** Run `ls ~/Desktop` in a Ouijit terminal, then attach a file from the Desktop in a chat. Both should prompt once, as "Ouijit", not "ouijit-holder" or "Ouijit Server". Allow it, update to the next build, and repeat: neither should ask again. A grant made to the app before this build does not carry over: macOS keeps grants per app, and the server is a separate app.
- **Microphone and camera.** In a terminal, run something that records, such as `ffmpeg -f avfoundation -list_devices true -i ""` and then a short capture. It should prompt once, as "Ouijit", and work after you allow it.
- **Keychain.** Connecting Linear, or the first launch after the key handoff, should show no keychain password dialog. Install the next update, then use Linear again: there should still be no dialog.
- **Key handoff, once.** On the first launch after updating, macOS may ask once whether Ouijit may use "ouijit Safe Storage". The old background helper created that item and the app now reads it to hand the Linear key over. Allow it. A second prompt, or one on any later launch, is a bug.
- **Gatekeeper.** No "damaged" or "cannot be opened" alert at any point during install or update.
