import assert from 'node:assert/strict';
import test from 'node:test';
import { foldHistory, indexHistory } from '../dist/shared/history-match.js';

test('literal history highlights use the original indices after composition and case expansion', () => {
  const text = '🙂 İ \r\nCafe\u0301 [0].* / CAFÉ [0].*';
  const find = indexHistory(text);
  const hits = find('café [0].*');
  const hit = i => text.slice(hits.at(i).start, hits.at(i).end);
  assert.equal(hits.length, 2);
  assert.equal(hit(0), 'Cafe\u0301 [0].*');
  assert.equal(hit(1), 'CAFÉ [0].*');
  assert.equal(hits.at(2), undefined);
  assert.equal(find('café [0].*', true).length, 1);
  assert.deepEqual(find('i').at(0), {start: 3, end: 4});
  assert.equal(find('é.*').length, 0);
  assert.equal(find('').length, 0);
  assert.equal(find('\r\n').length, 1);
});

test('history matching and stored offsets agree for dense and multilingual attachments', () => {
  const text = '한글 e\u0301 😀'.repeat(5000);
  const find = indexHistory(text);
  for (const term of ['\u1112\u1161\u11ab글', 'É', '😀']) {
    const matches = find(term);
    assert.equal(matches.length, 5000);
    for (const i of [0, 201, 4999]) {
      const {start,end} = matches.at(i);
      assert.equal(foldHistory(text.slice(start, end)), foldHistory(term));
    }
  }
  const dense = indexHistory('x'.repeat(128 * 1024))('x');
  assert.equal(dense.length, 128 * 1024);
  assert.deepEqual(dense.at(dense.length - 1), {start: dense.length - 1, end: dense.length});
});
