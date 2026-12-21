// Windows behaviour that can be checked on any platform: Codex dictation without a
// Parakeet fallback, the excluded process tree, and CmdOrCtrl in movement chords.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { AudioPipeline } = require('../src/audio.cjs');
const { heldChord } = require('../src/window-movement.cjs');

async function pipeline(t, dictation, options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'companion-windows-'));
  const p = new AudioPipeline({ helper: path.join(__dirname, 'capture-fixture.cjs'), directory, startupTimeout: 2000, dictation, engine: 'codex', localFallback: false, platform: 'win32', ...options });
  p.loads = 0; p.prepare = async () => { p.loads++; };
  t.after(async () => { await p.stop(); await fs.rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }); });
  return { p, file: path.join(directory, 'segment.wav') };
}

test('without Parakeet, a failed Codex request loses only that speech and listening continues', async t => {
  let calls = 0; const problems = [];
  const { p, file } = await pipeline(t, { credentials: async () => ({}), transcribe: async (f, source) => { if (++calls === 1) throw new Error('HTTP 503'); return { text: 'second try', source, engine: 'codex' }; } });
  p.on('problem', message => problems.push(message));
  await p.start();
  assert.equal((await p.transcribe(file, 'Me')).text, '');
  assert.match(problems.join(' '), /Codex dictation could not transcribe.*HTTP 503.*Listening continues/);
  assert.equal(p.usesCodex(), true); assert.equal(p.listening, true);
  assert.equal((await p.transcribe(file, 'Me')).text, 'second try');
  assert.equal(p.loads, 0); assert.equal(p.engineLabel(), 'Codex dictation');
});

test('without Parakeet, a missing Codex sign-in stops Listen from starting', async t => {
  const { p } = await pipeline(t, { credentials: async () => { throw new Error('Codex dictation needs a ChatGPT sign-in. Run codex login in a terminal.'); } });
  await assert.rejects(p.start(), /ChatGPT sign-in/);
  assert.equal(p.loads, 0); assert.equal(p.capture, undefined);
});

test('the companion process tree is excluded from computer audio', async t => {
  const { p } = await pipeline(t, { credentials: async () => ({}) }, { excludePid: 4242 });
  await p.start();
  const args = p.capture.spawnargs;
  assert.equal(args[args.indexOf('--exclude-pid') + 1], '4242');
});

test('a muted microphone is reported while listening carries on', async t => {
  const problems = [];
  const { p } = await pipeline(t, { credentials: async () => ({}) });
  p.on('problem', message => problems.push(message));
  await p.start({ microphone: 'muted' });
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.match(problems.join(' '), /muted in Windows/);
  assert.equal(p.listening, true);
});

test('CmdOrCtrl movement chords use Control outside macOS', () => {
  assert.deepEqual(heldChord('CmdOrCtrl+Up', 'win32'), { key: 126, modifiers: 4096 });
  assert.deepEqual(heldChord('CmdOrCtrl+Up', 'darwin'), { key: 126, modifiers: 256 });
  assert.deepEqual(heldChord('Control+Left', 'win32'), { key: 123, modifiers: 4096 });
  assert.equal(heldChord('Control+Alt+L', 'win32'), null);
});
