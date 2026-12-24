import { hasPushListeners, pushRaw } from '../ipc/helpers';
import { PRODUCT_NAME } from '../appIdentity';

/** Cropping and scaling need Chromium's decoder, which only the app has. */
export interface SquareRequest {
  id: number;
  image: Uint8Array;
  /** EXIF orientation, 1 to 8. */
  orientation: number;
}

const TIMEOUT_MS = 30_000;
const NO_APP = `${PRODUCT_NAME} has to be open to set a project image`;
const waiting = new Map<number, (png: Uint8Array | null | undefined) => void>();
let next = 0;

/** A square PNG of the image, upright; null when the app could not decode it. */
export function squareInApp(image: Uint8Array, orientation: number): Promise<Uint8Array | null> {
  if (!hasPushListeners()) return Promise.reject(new Error(NO_APP));
  return new Promise((resolve, reject) => {
    const id = ++next;
    const timer = setTimeout(() => settle(undefined), TIMEOUT_MS);
    function settle(png: Uint8Array | null | undefined) {
      clearTimeout(timer);
      waiting.delete(id);
      if (png === undefined) reject(new Error(NO_APP));
      else resolve(png);
    }
    waiting.set(id, settle);
    const request: SquareRequest = { id, image, orientation };
    pushRaw('project-icon:square', [request]);
  });
}

export function answerSquare(id: number, png: Uint8Array | null): void {
  waiting.get(id)?.(png);
}
