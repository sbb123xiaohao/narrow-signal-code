import test from 'node:test';
import assert from 'node:assert/strict';
import { coreFromLocation } from '../dist/shared/core-routing.js';

test('Daily and Work URL aliases survive switching, reload and explicit selection', () => {
  for (const [path, query, expected] of [
    ['/daily', '', 'daily'], ['/work', '', 'work'], ['/', '', 'work'],
    ['/workbench.html', '?core=daily', 'daily'], ['/workbench.html', '?core=work', 'work'],
    ['/daily', '?core=work', 'work'], ['/work', '?core=daily', 'daily'],
    ['/daily', '?core=invalid', 'daily'],
  ]) assert.equal(coreFromLocation(path, query), expected, path + query);
});
