import test from 'node:test';
import assert from 'node:assert/strict';
import { restoreNewlines } from '../dist/shared/merge-text.js';

test('manual resolution keeps identical text byte for byte and honours explicit removal', () => {
  for (const disk of ['你好🙂\r\nnext\r\n', 'a\rb\r', 'a\nb\n', 'x\r\r\ny\nz', 'x', '']) {
    assert.equal(restoreNewlines(disk.replace(/\r\n?/g, '\n'), disk), disk);
    assert.equal(restoreNewlines('', disk), '');
  }
});

test('manual resolution uses the conflict ending or file default and never forces an EOF newline', () => {
  assert.equal(restoreNewlines('首行\n次行', 'kept\r\n'), '首行\r\n次行');
  assert.equal(restoreNewlines('a\n\nb\n', 'one\rtwo\r'), 'a\r\rb\r');
  assert.equal(restoreNewlines('x\ny', 'z', '\r\n'), 'x\r\ny');
  assert.equal(restoreNewlines('x\n', '', '\r'), 'x\r');
});

test('mixed endings follow insertions, replacements and removals in separate hunks', () => {
  const disk = 'start\r\nA\nB\rC\r\nD\nlast';
  assert.equal(restoreNewlines('start\nadded\nA\nB\nchanged\nD\nlast', disk),
    'start\r\nadded\r\nA\nB\rchanged\r\nD\nlast');
  assert.equal(restoreNewlines('A\nC\nlast', disk), 'A\nC\r\nlast');
  assert.equal(restoreNewlines('first\nstart\nA\nB\nC\nD\nlast\n', disk), 'first\r\n' + disk + '\n');
});

test('a large manual rewrite preserves the unchanged prefix and suffix beyond the diff budget', () => {
  const before = Array.from({length: 240}, (_, i) => 'old ' + i + (i % 2 ? '\r' : '\r\n')).join('');
  const after = Array.from({length: 270}, (_, i) => 'new ' + i + '\n').join('');
  const tail = 'last\r\nend\n🙂';
  const resolved = restoreNewlines('header\n' + after + 'last\nend\n🙂', 'header\n' + before + tail);
  assert.equal(resolved.replace(/\r\n?/g, '\n'), 'header\n' + after + 'last\nend\n🙂');
  assert.ok(resolved.startsWith('header\nnew 0\r\nnew 1\r'));
  assert.ok(resolved.endsWith(tail));
});

test('empty lines remain separate when a CR line meets an LF-only blank line after editing', () => {
  assert.equal(restoreNewlines('one\n\nend','one\rtwo\nend'), 'one\r\r\nend');
  const endings = ['\r', '\n', '\r\n'];
  for (const a of endings) for (const b of endings) for (const c of endings) {
    const disk = 'A' + a + 'B' + b + 'C' + c + 'end';
    for (const edit of ['A\n\nC\nend','A\n\n\nend','\nB\n\nend','A\nB\n\n\nC\nend','A\n\n\n']) {
      assert.equal(restoreNewlines(edit, disk).replace(/\r\n?/g, '\n'), edit, JSON.stringify({disk,edit}));
    }
  }
});
