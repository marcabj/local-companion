const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');

// Script fixtures (tests) run under Node; Windows cannot execute a .cjs file directly.
const launch = (file, args, options) => /\.c?js$/.test(file) ? spawn(process.execPath, [file, ...args], options) : spawn(file, args, options);

class AudioPipeline extends EventEmitter {
  // localFallback=false (Windows, which has no Parakeet): a failed Codex request loses only that segment and listening continues.
  // excludePid: the computer-audio capture leaves out this process tree (the companion itself).
  constructor({ helper, python, worker, directory, dictation = null, engine = 'parakeet', startupTimeout = 15000, idleTimeoutMs = 45 * 60 * 1000, preview = () => false, localFallback = true, excludePid = null, platform = process.platform }) {
    super(); Object.assign(this, { helper, python, worker, directory, dictation, engine, startupTimeout, idleTimeoutMs, preview, localFallback, excludePid, platform });
    this.inFlight = new Set(); this.jobs = new Set(); this.flushWaiters = new Map(); this.pending = new Map(); this.sequence = 0; this.listening = false;
    // Live preview state: the newest unfinished utterance per source, the one being transcribed, and utterance generations.
    this.partialQueue = new Map(); this.partialInFlight = null; this.generations = new Map(); this.shownPartial = new Map();
  }
  // Previews are display-only. Only the newest one per source is kept, and it is sent only while no finished segment waits.
  queuePartial(m, sessionId) {
    if (this.usesCodex() || !this.listening) { void fs.rm(m.path, { force: true }).catch(() => {}); return; }
    const stale = this.partialQueue.get(m.source);
    if (stale) void fs.rm(stale.path, { force: true }).catch(() => {});
    this.partialQueue.set(m.source, { path: m.path, source: m.source, at: m.at, tail: !!m.tail, sessionId, generation: this.generations.get(m.source) || 0 });
    this.pumpPartials();
  }
  pumpPartials() {
    if (this.partialInFlight || !this.workerReady || !this.asr || this.pending.size || !this.partialQueue.size) return;
    const [source, next] = this.partialQueue.entries().next().value;
    this.partialQueue.delete(source);
    const id = ++this.sequence;
    this.partialInFlight = { ...next, id }; this.inFlight.add(id);
    this.asr.stdin.write(JSON.stringify({ id, path: next.path, source }) + '\n');
  }
  finishPartial(m) {
    const partial = this.partialInFlight; this.partialInFlight = null; this.inFlight.delete(m.id);
    void fs.rm(partial.path, { force: true }).catch(() => {});
    if (m.type === 'transcript' && this.listening && partial.generation === (this.generations.get(partial.source) || 0)) {
      this.shownPartial.set(partial.source, partial.generation);
      this.emit('partial', { source: partial.source, text: m.text || '', at: partial.at, tail: partial.tail, sessionId: partial.sessionId });
    }
    this.pumpPartials();
  }
  // A finished segment supersedes the preview of its utterance; previews still in flight for it are dropped.
  startSegment(source) {
    const generation = this.generations.get(source) || 0;
    this.generations.set(source, generation + 1);
    const stale = this.partialQueue.get(source);
    if (stale) { this.partialQueue.delete(source); void fs.rm(stale.path, { force: true }).catch(() => {}); }
    return generation;
  }
  clearPartial(source, generation, sessionId) {
    if (!this.shownPartial.has(source) || this.shownPartial.get(source) > generation) return;
    this.shownPartial.delete(source);
    this.emit('partial', { source, text: '', at: 0, sessionId });
  }
  dropPartials() {
    for (const partial of this.partialQueue.values()) void fs.rm(partial.path, { force: true }).catch(() => {});
    this.partialQueue.clear(); this.shownPartial.clear();
  }
  // Codex dictation is used until a request fails; the rest of that Listen session then uses local Parakeet.
  usesCodex() { return this.engine === 'codex' && !!this.dictation && !this.fallback; }
  engineLabel() { return this.usesCodex() ? 'Codex dictation' : 'local Parakeet'; }
  setEngine(engine) { this.engine = engine; this.fallback = false; }
  fallBack(error) {
    if (!this.localFallback) { this.emit('problem', `Codex dictation could not transcribe that speech (${error.message}). Listening continues.`); return; }
    this.fallback = true; this.emit('status', `Codex dictation failed (${error.message}) · using local Parakeet`);
  }
  cancelIdleUnload() { clearTimeout(this.idleTimer); this.idleTimer = null; }
  scheduleIdleUnload() {
    this.cancelIdleUnload();
    if (this.closed || this.starting || this.capture || this.listening || this.jobs.size || this.pending.size || this.inFlight.size || !this.workerReady || !this.asr || this.unloading) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.closed || this.starting || this.capture || this.listening || this.jobs.size || this.pending.size || this.inFlight.size || !this.asr) return;
      const child = this.asr;
      this.unloading = new Promise(resolve => child.once('close', resolve)).finally(() => {
        this.unloading = null;
        if (!this.closed && !this.starting) this.emit('status', 'Parakeet unloaded · resumes with Listen');
      });
      child.kill();
    }, this.idleTimeoutMs);
    this.idleTimer.unref();
  }
  async prepare() {
    if (this.closed) throw new Error('Audio pipeline is closed.');
    this.cancelIdleUnload();
    if (this.unloading) await this.unloading;
    if (this.loading) return this.loading;
    this.loading = new Promise((resolve, reject) => {
      const child = this.asr = launch(this.python, ['-u', this.worker], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, TOKENIZERS_PARALLELISM: 'false' } });
      this.workerReady = false;
      let ready = false, errorTail = '';
      const timer = setTimeout(() => { reject(new Error('Parakeet setup timed out. Check your connection and retry.')); child.kill(); }, 600000);
      child.stderr.on('data', b => { errorTail = (errorTail + b).slice(-1500); });
      child.stdin.on('error', () => {});
      child.on('error', e => { clearTimeout(timer); reject(e); });
      child.on('close', () => {
        clearTimeout(timer); this.cancelIdleUnload(); this.loading = null; this.asr = null; this.workerReady = false; this.inFlight.clear();
        if (this.partialInFlight) { void fs.rm(this.partialInFlight.path, { force: true }).catch(() => {}); this.partialInFlight = null; }
        if (!ready) reject(new Error(errorTail || 'Parakeet could not start. Run the audio setup script.'));
        for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('Parakeet stopped.')); }
        this.pending.clear();
        this.emit('pending');
        if (this.listening) { this.emit('problem', 'Parakeet stopped. Listening has stopped.'); void this.stop(); }
      });
      createInterface({ input: child.stdout }).on('line', line => {
        let m; try { m = JSON.parse(line); } catch { return; }
        if (m.type === 'ready') { ready = true; this.workerReady = true; clearTimeout(timer); resolve(m); this.scheduleIdleUnload(); }
        if (m.type === 'status') this.emit('status', m.message);
        if (m.type === 'fatal') { clearTimeout(timer); reject(new Error(m.message)); }
        if (m.id !== undefined && this.partialInFlight?.id === m.id) { this.finishPartial(m); this.scheduleIdleUnload(); return; }
        const finished = this.inFlight.delete(m.id);
        const p = this.pending.get(m.id);
        if (p) { this.pending.delete(m.id); this.emit('pending'); clearTimeout(p.timer); m.type === 'error' ? p.reject(new Error(m.message)) : p.resolve(m); }
        if(finished && !p) this.emit('pending');
        this.pumpPartials();
        this.scheduleIdleUnload();
      });
    });
    return this.loading;
  }
  async transcribe(file, source) {
    if (this.usesCodex()) {
      if (this.pending.size >= 8) throw new Error('Transcription cannot keep up. Stop and restart listening.');
      const id = ++this.sequence;
      this.pending.set(id, { resolve() {}, reject() {}, timer: null }); this.emit('pending');
      try { return await this.dictation.transcribe(file, source); }
      catch (e) { this.fallBack(e); if (!this.localFallback) return { type: 'transcript', source, text: '', engine: 'codex' }; }
      finally { this.pending.delete(id); this.emit('pending'); }
    }
    await this.prepare();
    if (this.pending.size >= 8) throw new Error('Transcription cannot keep up. Stop and restart listening.');
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); this.emit('pending'); reject(new Error('Transcription timed out. Stop and restart listening.')); }, 60000);
      this.inFlight.add(id);
      this.pending.set(id, { resolve, reject, timer });
      this.emit('pending');
      this.asr.stdin.write(JSON.stringify({ id, path: file, source }) + '\n');
    });
  }
  async start({ microphone = '', pid = '', sessionId } = {}) {
    this.lastError = null;
    if (this.capture || this.starting) throw new Error('Audio capture is already starting or running.');
    this.starting = true; this.cancelIdleUnload(); this.fallback = false;
    try {
      // Check the Codex sign-in before capture so a missing login falls back to Parakeet up front.
      if (this.usesCodex()) await this.dictation.credentials().catch(e => { if (!this.localFallback) throw e; this.fallBack(e); });
      if (!this.usesCodex()) await this.prepare();
      this.emit('status', 'Starting microphone and computer audio…');
      await fs.mkdir(this.directory, { recursive: true });
      const args = ['--listen', this.directory, '--microphone', microphone, '--pid', String(pid)];
      if (this.excludePid) args.push('--exclude-pid', String(this.excludePid));
      if (this.preview() && !this.usesCodex()) args.push('--partials');
      const child = this.capture = launch(this.helper, args, { stdio: ['pipe', 'pipe', 'pipe'] });
      child.stdin.on('error', () => {});
      let ready = false, failStart, completeStart;
      const started = new Promise((resolve, reject) => { completeStart = resolve; failStart = reject; });
      const permissions = this.platform === 'win32' ? 'Windows microphone privacy settings and your audio devices' : 'macOS system audio and microphone permissions';
      const timer = setTimeout(() => { failStart(new Error(`Audio capture timed out. Check ${permissions}, then try again.`)); child.kill(); }, this.startupTimeout);
      child.on('error', e => { clearTimeout(timer); failStart(e); });
      child.stderr.on('data', () => {});
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        const expected = this.closed || this.stoppingCapture === child;
        if(this.stoppingCapture === child) this.stoppingCapture = null;
        this.capture = null; this.listening = false; this.dropPartials(); this.emit('listening', false); this.scheduleIdleUnload();
        if (!ready) failStart(new Error('Audio capture stopped before it was ready. Check microphone and system audio permissions.'));
        else if (!expected && !this.lastError) {
          this.lastError = `Audio capture stopped unexpectedly (${signal || `exit ${code}`}). Check the microphone connection and retry Listen.`;
          this.emit('problem', this.lastError);
        }
      });
      createInterface({ input: child.stdout }).on('line', async line => {
        let m; try { m = JSON.parse(line); } catch { return; }
        if (m.type === 'status') this.emit('status', m.message.replace('local Parakeet', this.engineLabel()));
        if (m.type === 'started') { ready = true; clearTimeout(timer); this.listening = true; this.emit('listening', true); completeStart(); }
        if (m.type === 'level') this.emit('level', m);
        // A warning (such as a muted microphone) is shown while listening carries on.
        if (m.type === 'warning') this.emit('problem', m.message);
        if (m.type === 'error') { this.lastError=m.message; clearTimeout(timer); if (!ready) failStart(new Error(m.message)); else this.emit('problem', m.message); void this.stop(); }
        if (m.type === 'flushed') { this.flushWaiters.get(m.id)?.(); this.flushWaiters.delete(m.id); }
        if (m.type === 'partial') this.queuePartial(m, sessionId);
        if (m.type === 'segment') {
          const generation = this.startSegment(m.source);
          const job = (async () => {
          try { const result = await this.transcribe(m.path, m.source); if (result.text) this.emit('transcript', { ...result, at: m.at, sessionId }); }
          catch (e) { this.lastError=e.message; this.emit('problem', e.message); void this.stop(); }
          finally { this.clearPartial(m.source, generation, sessionId); await fs.rm(m.path, { force: true }).catch(() => {}); }
          })();
          this.jobs.add(job); job.finally(() => { this.jobs.delete(job); this.emit('pending'); this.scheduleIdleUnload(); });
        }
      });
      await started;
    } finally { this.starting = false; this.scheduleIdleUnload(); }
  }
  async flush() {
    const child = this.capture;
    if (child && this.listening && child.exitCode === null) {
      const id = String(++this.sequence);
      await new Promise((resolve,reject) => {
        const timer=setTimeout(()=>{this.flushWaiters.delete(id);reject(new Error('Audio did not flush in time. Try Assist again.'));},5000);
        this.flushWaiters.set(id,()=>{clearTimeout(timer);resolve();});
        child.stdin.write(`flush:${id}\n`);
      });
    }
    await this.drain();
    if(this.lastError) throw new Error(this.lastError);
  }
  async drain() { await Promise.all([...this.jobs]); }
  async stop() {
    const child = this.capture;
    if (!child || child.exitCode !== null || child.signalCode !== null) { await this.drain(); this.scheduleIdleUnload(); return; }
    this.stoppingCapture = child;
    child.stdin.end('stop\n');
    const timer = setTimeout(() => child.kill(), 3000);
    child.once('close', () => clearTimeout(timer));
    await new Promise(resolve => child.once('close', resolve));
    await this.drain();
    this.scheduleIdleUnload();
  }
  close() { this.closed = true; this.cancelIdleUnload(); this.capture?.kill(); this.asr?.kill(); }
}
module.exports = { AudioPipeline };
