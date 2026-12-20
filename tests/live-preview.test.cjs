const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { AudioPipeline } = require('../src/audio.cjs');

async function setup(t, options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'companion-preview-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const p = new AudioPipeline({ helper: 'unused', directory, ...options });
  const writes = [], events = [];
  Object.assign(p, { listening: true, workerReady: true, asr: { stdin: { write: line => writes.push(JSON.parse(line)) } } });
  p.on('partial', e => events.push(e));
  const file = async name => { const f = path.join(directory, name); await fs.writeFile(f, 'wav'); return f; };
  // Deletion is asynchronous: wait briefly for it before checking.
  const exists = async f => { for (let i = 0; i < 50; i++) { if (!await fs.access(f).then(() => true, () => false)) return false; await new Promise(r => setTimeout(r, 10)); } return true; };
  return { p, writes, events, file, exists };
}

test('only the newest preview per source is transcribed; superseded files are removed', async t => {
  const { p, writes, events, file, exists } = await setup(t);
  const [a, b, c] = [await file('a.wav'), await file('b.wav'), await file('c.wav')];
  p.queuePartial({ path: a, source: 'Computer', at: 1 }, 's');
  p.queuePartial({ path: b, source: 'Computer', at: 1 }, 's');
  p.queuePartial({ path: c, source: 'Computer', at: 1 }, 's');
  assert.deepEqual(writes.map(w => w.path), [a], 'one preview at a time');
  assert.equal(await exists(b), false, 'a preview replaced before it was sent is deleted');
  p.finishPartial({ type: 'transcript', id: writes[0].id, text: 'tell me about' });
  assert.deepEqual(events, [{ source: 'Computer', text: 'tell me about', at: 1, tail: false, sessionId: 's' }]);
  assert.deepEqual(writes.map(w => w.path), [a, c], 'the newest waiting preview goes next');
});

test('finished segments go first and make in-flight previews of their utterance stale', async t => {
  const { p, writes, events, file } = await setup(t);
  p.pending.set(99, {});
  p.queuePartial({ path: await file('a.wav'), source: 'Me', at: 1 }, 's');
  assert.equal(writes.length, 0, 'previews wait while a finished segment is transcribing');
  p.pending.clear(); p.pumpPartials();
  assert.equal(writes.length, 1);
  const generation = p.startSegment('Me');
  p.finishPartial({ type: 'transcript', id: writes[0].id, text: 'old words' });
  assert.deepEqual(events, [], 'a preview that returns after its segment finished is dropped');
  p.clearPartial('Me', generation, 's');
  assert.deepEqual(events, [], 'nothing shown, nothing to clear');
});

test('the shown preview clears when its final transcript lands, but not a newer one', async t => {
  const { p, writes, events, file } = await setup(t);
  p.queuePartial({ path: await file('a.wav'), source: 'Computer', at: 1 }, 's');
  p.finishPartial({ type: 'transcript', id: writes[0].id, text: 'first utterance' });
  const first = p.startSegment('Computer');
  p.queuePartial({ path: await file('b.wav'), source: 'Computer', at: 5 }, 's');
  p.finishPartial({ type: 'transcript', id: writes[1].id, text: 'second' });
  p.clearPartial('Computer', first, 's');
  assert.deepEqual(events.map(e => e.text), ['first utterance', 'second'], 'the newer utterance stays visible');
  const second = p.startSegment('Computer');
  p.clearPartial('Computer', second, 's');
  assert.deepEqual(events.map(e => e.text), ['first utterance', 'second', '']);
});

test('Codex dictation never transcribes previews', async t => {
  const { p, writes, file, exists } = await setup(t, { engine: 'codex', dictation: {} });
  const a = await file('a.wav');
  p.queuePartial({ path: a, source: 'Computer', at: 1 }, 's');
  assert.equal(writes.length, 0); assert.equal(await exists(a), false);
});

test('Listen asks the helper for previews only when enabled, and they reach the app', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'companion-preview-start-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const p = new AudioPipeline({ helper: path.join(__dirname, 'capture-fixture.cjs'), python: path.join(__dirname, 'asr-fixture.cjs'), worker: 'fixture', directory, preview: () => true, idleTimeoutMs: 80 });
  t.after(() => { p.close(); });
  const partial = new Promise(resolve => p.once('partial', resolve));
  await p.start({ sessionId: 'live' });
  assert.deepEqual(await partial, { source: 'Computer', text: 'preserved speech', at: 2, tail: false, sessionId: 'live' });
  await p.stop();
  const off = new AudioPipeline({ helper: path.join(__dirname, 'capture-fixture.cjs'), python: path.join(__dirname, 'asr-fixture.cjs'), worker: 'fixture', directory, preview: () => false, idleTimeoutMs: 80 });
  t.after(() => { off.close(); });
  let previews = 0; off.on('partial', () => previews++);
  await off.start({ sessionId: 'quiet' }); await new Promise(r => setTimeout(r, 300)); await off.stop();
  assert.equal(previews, 0);
});
