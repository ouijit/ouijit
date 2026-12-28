import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { MakerZIP } from '@electron-forge/maker-zip';
import { MakerDeb } from '@electron-forge/maker-deb';
import { MakerDMG } from '@electron-forge/maker-dmg';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { FuseV1Options, FuseVersion } from '@electron/fuses';
import { PublisherGitHub } from '@electron-forge/publisher-github';
import path from 'path';
import fs from 'fs';
import { resolveSigningIdentity, notarizeAllowingUnstapled, notarizeDMGs } from './forge.dmg';
import {
  buildOuidPayload,
  CLI_ENTITLEMENTS,
  SERVER_APP,
  SERVER_ENTITLEMENTS,
  SERVER_HOLDER,
} from './scripts/build-ouid-payload.mjs';
import { checkMacosMinimum } from './scripts/check-macos-minimum.mjs';
import { packLinuxArchive } from './scripts/pack-linux-archive.mjs';
import { IDENTITY as identity, assetBase } from './src/appIdentities.mjs';

const dmgSigningIdentity = resolveSigningIdentity();

// A build with its own bundle ids and name, to test beside an installed Ouijit.
// OUIJIT_UPDATE_CHECK=1 makes one for scripts/check-update-install.mjs: its own ids, the shipped bundle and
// executable names, and opened by LaunchServices (as Squirrel relaunches it) headless on that check's data.
const updateCheck = process.env.OUIJIT_UPDATE_CHECK === '1';
const testHome = process.env.OUIJIT_TEST_BUILD_HOME || updateCheck;
const UPDATE_CHECK_ROOT = '/private/tmp/ouijit-update-check';
const appName = testHome ? `${identity.slug}-test` : identity.slug;
const appBundleId = testHome ? 'com.electron.ouijit.test' : 'com.electron.ouijit';
// The holder in Ouijit Server.app is signed with this identifier too, so macOS takes it for the same app.
const ouidBundleId = testHome ? 'com.ouijit.ouid.test' : 'com.ouijit.ouid';

// Copy a directory tree. Does NOT preserve unix permissions (fs.copyFileSync doesn't),
// so anything that needs +x must be chmod'd explicitly after copying.
const copyRecursive = (src: string, dest: string) => {
  if (!fs.existsSync(src)) throw new Error(`Missing ${src}`);
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
};

const config: ForgeConfig = {
  packagerConfig: {
    // The bundle and what macOS shows. The runtime name stays the package's, since userData and Electron's
    // safeStorage Keychain item are named after it.
    name: process.platform === 'darwin' && (!testHome || updateCheck) ? identity.productName : appName,
    // The executable takes this name too, and on macOS it has to stay the bundle's. Where the running app's
    // executable is named as its bundle, Squirrel.Mac's ShipIt installs an update at <update's executable>.app
    // and relaunches through the ShipIt at the old path, which is then gone; the same name keeps the path.
    appBundleId,
    // Disabled ASAR because native modules don't load reliably from archives.
    // Node's native module loader expects .node files on the real filesystem.
    asar: false,
    // The Vite plugin's own filter keeps every path starting with `/.vite`, which takes `.vite-e2e` along.
    ignore: (file: string) => !!file && file !== '/.vite' && !file.startsWith('/.vite/'),
    icon: './src/assets/icons/icon',
    extendInfo: {
      NSMicrophoneUsageDescription: 'Allows programs run in Ouijit terminals to use the microphone.',
      NSCameraUsageDescription: 'Allows programs run in Ouijit terminals to use the camera.',
      ...(updateCheck && {
        LSUIElement: true,
        LSEnvironment: {
          OUIJIT_E2E: '1',
          OUIJIT_E2E_STUB_AGENTS: '1',
          OUIJIT_DISABLE_UPDATES: '1',
          OUIJIT_TEST_USER_DATA: `${UPDATE_CHECK_ROOT}/user-data`,
        },
      }),
    },
    osxSign: process.env.SKIP_SIGN
      ? undefined
      : {
          batchCodesignCalls: true,
          optionsForFile: (file: string) =>
            file.endsWith(`/${SERVER_APP}/Contents/MacOS/${SERVER_HOLDER}`)
              ? { entitlements: SERVER_ENTITLEMENTS, additionalArguments: ['--identifier', ouidBundleId] }
              : file.endsWith('/ouid/bin/ouijit')
                ? { entitlements: CLI_ENTITLEMENTS }
                : { entitlements: file.includes(`/${SERVER_APP}`) ? SERVER_ENTITLEMENTS : './entitlements.mac.plist' },
        },
    // ── Native module packaging ──────────────────────────────────────────
    //
    // Why this is needed:
    //   electron-forge's VitePlugin strips node_modules from the package
    //   (since Vite bundles JS). Native modules marked as rolldown externals
    //   still need their real files on disk. This hook copies them in.
    //
    // For cross-builds (e.g. Linux from macOS), set OUIJIT_CROSS_STAGING
    // to a directory with pre-built binaries for the target platform.
    afterCopy: [
      async ({ buildPath, platform, arch }) => {
        const staging = process.env.OUIJIT_CROSS_STAGING;
        const nodeModulesDest = path.join(buildPath, 'node_modules');

        // 1. Copy all native modules
        const modulesToCopy = ['koffi', `@koromix/koffi-${platform}-${arch}`, 'better-sqlite3'];
        for (const mod of modulesToCopy) {
          const stagedSrc = staging ? path.join(staging, 'node_modules', mod) : null;
          const src = stagedSrc && fs.existsSync(stagedSrc) ? stagedSrc : path.join(__dirname, 'node_modules', mod);
          const dest = path.join(nodeModulesDest, mod);
          console.log(`Copying ${mod} from ${src}`);
          copyRecursive(src, dest);
        }

        // better-sqlite3 loads only prebuilds/<platform>-<arch>.node here; the
        // Mac and Linux ones go to machines reached over SSH, and the rest is
        // SQLite's sources and Windows.
        const sqliteDest = path.join(nodeModulesDest, 'better-sqlite3');
        for (const dir of ['deps', 'src', 'build', 'node_modules']) {
          fs.rmSync(path.join(sqliteDest, dir), { recursive: true, force: true });
        }
        for (const prebuild of fs.readdirSync(path.join(sqliteDest, 'prebuilds'))) {
          if (prebuild.startsWith('win32-')) fs.rmSync(path.join(sqliteDest, 'prebuilds', prebuild));
        }

        // 3. What ouid installs from on this computer, and is made from for another.
        await buildOuidPayload(path.join(buildPath, '..', 'ouid'), {
          platform,
          arch,
          version: JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version,
          bundleId: ouidBundleId,
          staging: staging ?? undefined,
        });
        if (testHome) {
          const manifest = path.join(buildPath, 'package.json');
          const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'));
          fs.writeFileSync(manifest, JSON.stringify({ ...pkg, name: appName, productName: appName }, null, 2));
        }

        // 5. Copy app icon for Linux
        if (platform === 'linux') {
          const iconSrc = path.join(__dirname, 'src', 'assets', 'icons', 'icon.png');
          if (fs.existsSync(iconSrc)) {
            const iconDest = path.join(buildPath, 'icon.png');
            fs.copyFileSync(iconSrc, iconDest);
            console.log(`Copied icon.png for Linux`);
          }
        }
      },
    ],
  },
  // Every native module here is N-API, so none needs rebuilding for Electron.
  rebuildConfig: { onlyModules: [] },
  hooks: {
    postMake: async (_config, makeResults) => {
      // Stabilize artifact filenames so GitHub release asset URLs are stable
      // across versions (enables /releases/latest/download/<name>)
      for (const result of makeResults) {
        result.artifacts = result.artifacts.map((artifact) => {
          const dir = path.dirname(artifact);
          const ext = path.extname(artifact);
          const base = path.basename(artifact, ext);
          // maker-dmg can't see targetArch in its static config, so each DMG is
          // emitted with the same version-stamped name and would collide on the
          // shared release. Rename here (result.arch is available) to a stable,
          // arch-distinct, version-less name matching the ZIP convention.
          // maker-deb stamps the version between underscores (ouijit_1.0.6_amd64), out of the pattern's reach.
          const stripped =
            ext === '.dmg' || (ext === '.zip' && result.platform === 'darwin')
              ? assetBase(identity, 'darwin', result.arch)
              : ext === '.deb'
                ? assetBase(identity, 'linux', result.arch)
                : // Match patterns like "ouijit-1.0.6-darwin-arm64" or "ouijit-darwin-arm64-1.0.6"
                  base.replace(/-\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+$)?/, '');
          if (stripped === base) return artifact;
          const newPath = path.join(dir, stripped + ext);
          fs.renameSync(artifact, newPath);
          console.log(`Renamed ${path.basename(artifact)} → ${stripped + ext}`);
          return newPath;
        });
      }

      for (const result of makeResults) {
        if (result.platform !== 'linux' || !result.artifacts.some((artifact) => artifact.endsWith('.zip'))) continue;
        const packaged = path.join(__dirname, 'out', `${appName}-${result.platform}-${result.arch}`);
        result.artifacts.push(
          ...packLinuxArchive(packaged, path.dirname(result.artifacts[0]), {
            identity,
            arch: result.arch,
            version: result.packageJSON.version,
          }),
        );
      }

      for (const result of makeResults) {
        // scripts/notarize-and-smoke.mjs does this in a release, beside the smoke tests.
        if (result.platform !== 'darwin' || process.env.OUIJIT_DMG_NOTARIZED_LATER) continue;
        await notarizeDMGs(result.artifacts);
      }

      return makeResults;
    },
    postPackage: async (_config, options) => {
      if (options.platform !== 'darwin') return;
      for (const entry of fs.readdirSync(options.outputPaths[0])) {
        if (entry.endsWith('.app')) checkMacosMinimum(path.join(options.outputPaths[0], entry));
      }

      if (process.env.SKIP_NOTARIZE) return;

      const appPath = path.join(options.outputPaths[0], `${identity.productName}.app`);

      if (!fs.existsSync(appPath)) {
        console.log('App not found for notarization:', appPath);
        return;
      }

      console.log(`Notarizing ${appPath}...`);
      await notarizeAllowingUnstapled(appPath);
      console.log('Notarization complete!');
    },
  },
  makers: [
    new MakerSquirrel({}),
    // macOS ZIP is required for Squirrel.Mac auto-updates; the DMG below is the first-install download.
    new MakerZIP({}, ['darwin', 'linux']),
    new MakerDeb({}),
    new MakerDMG(
      {
        // Mounted volume title only. Leave `name` unset so the DMG filename is
        // renamed to a stable, arch-distinct name in the postMake hook below
        // (where targetArch is available, unlike here in the static config).
        title: identity.productName,
        icon: './src/assets/icons/icon.icns',
        background: './src/assets/dmg/background.png',
        format: 'ULFO',
        iconSize: 144,
        additionalDMGOptions: {
          window: {
            size: { width: 720, height: 460 },
          },
          ...(dmgSigningIdentity ? { 'code-sign': { 'signing-identity': dmgSigningIdentity } } : {}),
        },
        contents: (opts) => [
          { x: 180, y: 235, type: 'file', path: opts.appPath },
          { x: 540, y: 235, type: 'link', path: '/Applications' },
        ],
      },
      ['darwin'],
    ),
  ],
  publishers: [
    new PublisherGitHub({
      repository: {
        owner: 'ouijit',
        name: 'ouijit',
      },
      draft: true,
      generateReleaseNotes: true,
    }),
  ],
  plugins: [
    new VitePlugin({
      // `build` can specify multiple entry builds, which can be Main process, Preload scripts, Worker process, etc.
      // If you are familiar with Vite configuration, it will look really familiar.
      build: [
        {
          // `entry` is just an alias for `build.lib.entry` in the corresponding file of `config`.
          entry: 'src/main.ts',
          config: 'vite.main.config.mts',
          target: 'main',
        },
        {
          entry: 'src/preload.ts',
          config: 'vite.preload.config.mts',
          target: 'preload',
        },
      ],
      renderer: [
        {
          name: 'main_window',
          config: 'vite.renderer.config.mts',
        },
      ],
    }),
    // Fuses are used to enable/disable various Electron functionality
    // at package time, before code signing the application
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      // These must be disabled since we're not using ASAR (see packagerConfig.asar above)
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: false,
      [FuseV1Options.OnlyLoadAppFromAsar]: false,
    }),
  ],
};

export default config;
