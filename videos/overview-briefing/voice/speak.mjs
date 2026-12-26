// Speaks script.json, one WAV a line. Usage: node speak.mjs <voice> <speed> <outdir>
import { KokoroTTS } from 'kokoro-js';
import { env } from '@huggingface/transformers';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

env.allowRemoteModels = false;
env.localModelPath = fileURLToPath(new URL('models/', import.meta.url));
env.useFSCache = false;

const online = await fetch('https://registry.npmjs.org/').then(
  () => true,
  () => false,
);
if (online) {
  console.error('The network is reachable. Run this under render.sb.');
  process.exit(1);
}

const [, , voice, speed, out] = process.argv;
const lines = JSON.parse(fs.readFileSync(new URL('script.json', import.meta.url), 'utf8'));
const tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', {
  dtype: 'fp32',
  device: 'cpu',
  session_options: { intraOpNumThreads: 4 },
});
fs.mkdirSync(out, { recursive: true });
for (const [i, text] of lines.entries()) {
  const take = await tts.generate(text, { voice, speed: Number(speed) });
  await take.save(`${out}/${i + 1}.wav`);
  console.log(i + 1, (take.audio.length / take.sampling_rate).toFixed(2) + 's');
}
