# The Overview

A 30-second film made with [Bloodshot](https://github.com/anomalyco/bloodshot): a location briefing in five shots, with real app captures as the place. 1080p, 24 fps. The video itself is not in the repo.

- `overview_briefing.blood`: picture, titles, score, effects and mix.
- `assets/`: the captures. `running`, `done` and `card` are the Overview scene of `npm run capture`, with its demo data changed so the Machines chat, its task and its pull request run on a machine called Studio. `done` is the same scene after the work has finished. `runs` is cropped from the automation capture.
- `voice/`: the narration script, and what speaks it.
- `render.sb`: the macOS sandbox the voice and the renders run in.

## Voice

Bloodshot has no speech synthesis. The narrator is Kokoro 82M, run on this computer with the network off: voice `bm_george`, speed 1.04.

```sh
WORK=/private/tmp/briefing   # everything below stays in here
mkdir -p $WORK && cp -R videos/overview-briefing/. $WORK
cd $WORK/voice && npm ci --ignore-scripts
```

Put `config.json`, `tokenizer.json`, `tokenizer_config.json` and `onnx/model.onnx` from revision `1939ad2a8e416c0acfeecc08a694d14ef25f2231` of `onnx-community/Kokoro-82M-v1.0-ONNX` in `voice/models/onnx-community/Kokoro-82M-v1.0-ONNX/`. The SHA-256 of `model.onnx` is `8fbea51ea711f2af382e88c833d9e288c6dc82ce5e98421ea61c058ce21a34cb`.

```sh
sandbox-exec -D WORK=$WORK -D HOME_DIR=$HOME -f $WORK/render.sb "$(which node)" speak.mjs bm_george 1.04 $WORK/assets/voice
```

## Film

Made with Bloodshot at `8bce4b0d`. In its checkout, set up with its own toolchain script:

```sh
cp $WORK/overview_briefing.blood src/examples/flagship/
mkdir -p assets/ouijit && cp -R $WORK/assets/. assets/ouijit/
./scripts/bloodshot build overview_briefing
```

Move the checkout under `$WORK`, then, from inside it:

```sh
film() { nice -n 19 sandbox-exec -D WORK=$WORK -D HOME_DIR=$HOME -f $WORK/render.sb ./target/overview_briefing "$@"; }
film --lint
film --stills target/look --at 2s,14s,26.8s
BLOODSHOT_SPP=12 film --size 960x540 --scale 1 -o $WORK/draft.mp4
film -o $WORK/overview-briefing.mp4
```

Ouijit's own sandbox runs the setup and the build, but blocks Metal, so the renders need `render.sb`.
