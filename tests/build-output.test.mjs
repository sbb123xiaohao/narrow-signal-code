import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildDistribution } from '../scripts/build-output.mjs';

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'signal-build-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dist = path.join(root, 'dist');
  const file = name => path.join(dist, name);
  const read = name => readFileSync(file(name), 'utf8');
  const scratch = path.join(root, '.tmp');
  mkdirSync(scratch);
  writeFileSync(path.join(scratch, 'keep'), 'unrelated');
  const clean = () => assert.deepEqual(readdirSync(scratch), ['keep']);
  return { root, dist, file, read, clean };
}

test('first build and later replacements publish complete output without retaining stale assets', async t => {
  const { root, dist, file, read, clean } = fixture(t);
  await buildDistribution(root, async out => {
    assert.equal(existsSync(dist), false);
    writeFileSync(path.join(out, 'old.js'), 'old');
  });
  await buildDistribution(root, async out => {
    writeFileSync(path.join(out, 'new.js'), 'new');
    assert.equal(read('old.js'), 'old');
    assert.equal(existsSync(file('new.js')), false);
  });
  assert.deepEqual(readdirSync(dist), ['new.js']);
  assert.equal(read('new.js'), 'new');
  clean();
});

test('a rejected compiler leaves the browser and offline native runners intact', async t => {
  const { root, file, read, clean } = fixture(t);
  mkdirSync(file('native'), { recursive: true });
  writeFileSync(file('native/sandbox.json'), 'native manifest');
  writeFileSync(file('index.html'), 'previous');
  await assert.rejects(buildDistribution(root, async out => {
    writeFileSync(path.join(out, 'index.html'), 'unfinished');
    throw Error('compile failed');
  }), /compile failed/);
  assert.equal(read('native/sandbox.json'), 'native manifest');
  assert.equal(read('index.html'), 'previous');
  clean();
});

test('a failed final rename restores the previous distribution', async t => {
  const { root, dist, file, read, clean } = fixture(t);
  mkdirSync(dist);
  writeFileSync(file('index.html'), 'previous');
  await assert.rejects(buildDistribution(root, async out => {
    rmSync(out, { recursive: true });
  }), { code: 'ENOENT' });
  assert.equal(read('index.html'), 'previous');
  clean();
});
