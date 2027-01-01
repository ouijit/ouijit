import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test } from 'vitest';
import { APP_IDENTITIES } from '../appIdentities.mjs';

test('the install script carries the names the app is built and released under', () => {
  const script = fs.readFileSync(path.resolve(__dirname, '../../website/public/install.sh'), 'utf8');
  const value = (name: string) => new RegExp(`^${name}='(.*)'$`, 'm').exec(script)?.[1];
  expect({
    productName: value('PRODUCT_NAME'),
    slug: value('SLUG'),
    tagPrefix: value('TAG_PREFIX'),
    assetPrefix: value('ASSET_PREFIX'),
  }).toEqual(APP_IDENTITIES.stable);
});
