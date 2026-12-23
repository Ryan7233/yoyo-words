import assert from 'node:assert/strict';
import test from 'node:test';
import { audioKey, clipUrls, createClipPlayer, dictationText } from '../js/clips.js';
import { normalizeItems } from '../js/dictation-core.js';

test('录音文件名和花园一致；大小写、句末标点不影响', () => {
  assert.equal(audioKey('cat'), '06745c07');
  assert.equal(audioKey('Cat.'), audioKey('cat'));
  assert.deepEqual(clipUrls('cat'), ['/Yoyo-s_Garden/audio/en/s20/06745c07.mp3']);
});

test('花园带来的例句会保留，读成“词 → 例句 → 词”', () => {
  const [am, cat] = normalizeItems([{ word: 'am', sentence: 'I am Yoyo.' }, 'cat']);
  assert.equal(dictationText(am), 'am. I am Yoyo. am.');
  assert.equal(dictationText(cat), 'cat');
  const urls = clipUrls(dictationText(am));
  assert.equal(urls.length, 3);
  assert.equal(urls[0], urls[2]);
});

test('网页音频用不了时，改用系统声音读整段', () => {
  const said = [];
  createClipPlayer((text) => said.push(text)).speak('am. I am Yoyo. am.');
  assert.deepEqual(said, ['am. I am Yoyo. am.']);
});
