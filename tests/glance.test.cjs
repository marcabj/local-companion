const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');

function load(extra = {}) {
  const { window, document } = parseHTML(fs.readFileSync(require.resolve('../src/index.html'), 'utf8'));
  const actions = []; const handlers = {};
  window.companion = { action: async (name, value) => { actions.push({ name, value }); return { ok: true }; }, onState() {}, onLevel() {}, onPartial: fn => { handlers.partial = fn; }, onScroll: fn => { handlers.scroll = fn; }, snapshot: async () => ({}) };
  const context = vm.createContext({ window, document, console, setTimeout, clearTimeout, marked: { parse: s => s }, DOMPurify: { sanitize: s => s }, ...extra });
  vm.runInContext(fs.readFileSync(require.resolve('../src/renderer.js'), 'utf8'), context);
  const fixture = JSON.parse(require('./workflow-harness.cjs')().run('JSON.stringify(snapshot())'));
  return { window, document, context, actions, handlers, fixture, render: s => { context.fixture = s; vm.runInContext('render(fixture)', context); } };
}

test('live strip shows the newest words while listening, dims sent words and hides when idle', () => {
  const { document, render, fixture, handlers } = load();
  fixture.listening = true;
  fixture.session.transcript = [
    { id: 'a', source: 'Computer', text: 'tell me about yourself', at: 1 },
    { id: 'b', source: 'Me', text: 'sure so I', at: 2 },
  ];
  fixture.session.sentTranscriptKeys = ['a'];
  render(fixture);
  assert.equal(document.getElementById('live').hidden, false);
  const words = [...document.querySelectorAll('#live-words .w')];
  assert.deepEqual(words.map(w => w.textContent), ['tell', 'me', 'about', 'yourself', 'sure', 'so', 'I']);
  assert.ok(words[0].classList.contains('sent') && words[0].classList.contains('them'));
  assert.ok(words.at(-1).classList.contains('me') && !words.at(-1).classList.contains('sent'));
  handlers.partial({ source: 'Computer', text: 'and why this role', at: 3 });
  assert.equal(document.querySelector('#live-words .w.partial:last-child').textContent, 'role', 'in-progress words follow the finished ones');
  handlers.partial({ source: 'Computer', text: '', at: 3 });
  assert.equal(document.querySelector('#live-words .w.partial'), null);
  fixture.listening = false; render(fixture);
  assert.equal(document.getElementById('live').hidden, true);
});

test('live strip keeps only the last forty words', () => {
  const { document, render, fixture } = load();
  fixture.listening = true;
  fixture.session.transcript = [{ id: 'x', source: 'Computer', text: Array.from({ length: 60 }, (_, i) => 'w' + i).join(' '), at: 1 }];
  render(fixture);
  const words = [...document.querySelectorAll('#live-words .w')].map(w => w.textContent);
  assert.equal(words.length, 40); assert.equal(words.at(-1), 'w59');
});

test('status light reflects connection, thinking, answering and problems', () => {
  const { document, render, fixture } = load();
  const light = () => document.getElementById('status-light').className;
  render(fixture); assert.equal(light(), 'ready');
  fixture.session.messages = [{ role: 'user', text: 'Q' }, { role: 'assistant', text: '', state: 'working' }];
  fixture.busy = true; render(fixture); assert.equal(light(), 'thinking');
  fixture.session.messages[1].text = 'Answer'; render(fixture); assert.equal(light(), 'answering');
  fixture.problem = 'Codex sign-in expired.'; render(fixture); assert.equal(light(), 'problem');
  assert.equal(document.getElementById('status-light').getAttribute('aria-label'), 'Codex sign-in expired.');
});

test('the panel glows once when the first words of an answer arrive', () => {
  const { document, render, fixture } = load();
  fixture.session.messages = [{ role: 'user', text: 'Q' }, { role: 'assistant', text: '', state: 'working' }];
  fixture.busy = true; render(fixture);
  assert.equal(document.body.classList.contains('answer-arrived'), false);
  fixture.session.messages[1].text = 'First'; render(fixture);
  assert.equal(document.body.classList.contains('answer-arrived'), true);
  document.body.classList.remove('answer-arrived');
  fixture.session.messages[1].text = 'First words'; render(fixture);
  assert.equal(document.body.classList.contains('answer-arrived'), false, 'later streamed words do not glow again');
});

test('reading preferences set text size, background and focus view', () => {
  const { document, render, fixture } = load();
  fixture.preferences = { ...fixture.preferences, textSize: 'large', panelOpacity: .9, focusView: true };
  fixture.session.messages = [{ role: 'user', text: 'Q1' }, { role: 'assistant', text: 'A1', state: 'completed' }, { role: 'user', text: 'Q2' }, { role: 'assistant', text: 'A2', state: 'completed' }];
  render(fixture);
  assert.ok(document.body.classList.contains('text-large'));
  assert.ok(document.body.classList.contains('focus'));
  assert.equal(document.body.style.getPropertyValue('--panel-alpha'), '0.9');
  const latest = [...document.querySelectorAll('#messages .latest-turn')].map(m => m.textContent);
  assert.equal(latest.length, 2); assert.match(latest[0], /Q2/);
  // Earlier messages stay on screen in focus view.
  assert.equal(document.querySelectorAll('#messages .message').length, 4);
});

test('page shortcuts move by a screen with overlap, and the indicator counts pages of the latest answer', () => {
  const { document, context, handlers, render, fixture, window } = load({ requestAnimationFrame: fn => fn() });
  const content = document.getElementById('content');
  const scrolls = []; content.scrollTo = ({ top }) => { scrolls.push(top - content.scrollTop); content.scrollTop = top; };
  content.clientHeight = 400; content.scrollHeight = 1300; content.scrollTop = 0;
  window.HTMLElement.prototype.getBoundingClientRect = function () { return { top: this === content ? 0 : 6 - content.scrollTop }; };
  fixture.compact = false;
  fixture.session.messages = [{ role: 'user', text: 'Q' }, { role: 'assistant', text: 'Long answer', state: 'completed' }];
  render(fixture);
  handlers.scroll(1); assert.deepEqual(scrolls, [328]);
  handlers.scroll(-240); assert.deepEqual(scrolls, [328, -328], 'older step values still page');
  vm.runInContext('updatePageIndicator()', context);
  assert.equal(document.getElementById('page-indicator').textContent, '1/4', '1300px in a 400px view with 72px overlap takes four pages');
  content.scrollTop = 656; vm.runInContext('updatePageIndicator()', context);
  assert.equal(document.getElementById('page-indicator').textContent, '3/4');
  content.scrollTop = 900; vm.runInContext('updatePageIndicator()', context);
  assert.equal(document.getElementById('page-indicator').textContent, '4/4');
});

test('dragging the corner resizes the expanded panel and saves the size on release', () => {
  const { document, render, fixture, actions, window } = load({ requestAnimationFrame: fn => fn() });
  fixture.compact = false; render(fixture);
  window.innerWidth = 690; window.innerHeight = 500;
  const handle = document.getElementById('resize-handle');
  handle.onpointerdown({ preventDefault() {}, screenX: 100, screenY: 100, pointerId: 1 });
  handle.onpointermove({ screenX: 160, screenY: 250 });
  handle.onpointerup();
  assert.deepEqual(JSON.parse(JSON.stringify(actions.filter(a => a.name === 'resize-panel').map(a => a.value))), [{ width: 750, height: 650 }, { width: 750, height: 650, done: true }]);
});

test('a preview of a long utterance shows on its own, without older lines before a gap', () => {
  const { document, render, fixture, handlers } = load();
  fixture.listening = true;
  fixture.session.transcript = [{ id: 'old', source: 'Me', text: 'earlier answer', at: 1 }];
  render(fixture);
  handlers.partial({ source: 'Computer', text: 'the last few seconds', at: 5, tail: true });
  assert.deepEqual([...document.querySelectorAll('#live-words .w')].map(w => w.textContent), ['the', 'last', 'few', 'seconds']);
  handlers.partial({ source: 'Computer', text: 'short question', at: 5, tail: false });
  assert.deepEqual([...document.querySelectorAll('#live-words .w')].map(w => w.textContent), ['earlier', 'answer', 'short', 'question']);
});

test('the next page starts at a code block instead of splitting it', () => {
  const { document, handlers, render, fixture, window } = load({ requestAnimationFrame: fn => fn() });
  const content = document.getElementById('content');
  const targets = []; content.scrollTo = ({ top }) => { targets.push(top); content.scrollTop = top; };
  content.clientHeight = 400; content.scrollHeight = 2000; content.scrollTop = 0;
  let codeEnd = 900;
  const box = (top, bottom) => ({ top: top - content.scrollTop, bottom: bottom - content.scrollTop, height: bottom - top });
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    if (this === content) return { top: 0, bottom: 400, height: 400 };
    if (this.tagName === 'H3') return box(300, 324);
    if (this.tagName === 'PRE') return box(330, codeEnd);
    return box(6, 26);
  };
  fixture.compact = false;
  fixture.session.messages = [{ role: 'user', text: 'Q' }, { role: 'assistant', text: '<p>Intro</p><h3>Code</h3><pre><code>x</code></pre><p>After</p>', state: 'completed' }];
  render(fixture);
  handlers.scroll(1);
  assert.deepEqual(targets, [292], 'the page starts at the Code heading, not mid-block');
  handlers.scroll(1);
  assert.deepEqual(targets, [292, 620], 'from there paging continues a screen at a time');
  content.scrollTop = 0; targets.length = 0; codeEnd = 390;
  handlers.scroll(1);
  assert.deepEqual(targets, [328], 'a block already fully on screen does not change the step');
});

test('controls tuck away while an answer is on screen and return for the pointer or a question', async () => {
  const timers = [];
  const { document, render, fixture, window, actions } = load({ setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout: () => {} });
  const tucked = () => document.body.classList.contains('tucked');
  const shown = () => document.body.classList.contains('controls-in');
  fixture.compact = false;
  render(fixture);
  assert.equal(tucked(), false, 'an empty chat keeps the message bar');
  fixture.session.messages = [{ role: 'user', text: 'Q' }, { role: 'assistant', text: 'Answer', state: 'working' }];
  render(fixture);
  assert.equal(tucked(), true); assert.equal(shown(), false);
  document.dispatchEvent(new window.Event('mouseover'));
  assert.equal(shown(), true, 'pointing at the panel brings the controls back');
  let inside = true;
  window.companion.action = async (name, value) => { actions.push({ name, value }); return { ok: true, value: name === 'pointer-inside' ? inside : null }; };
  document.documentElement.dispatchEvent(new window.Event('mouseleave'));
  await timers.shift()();
  assert.equal(shown(), true, 'still over a drag area, so the controls stay');
  inside = false;
  await timers.shift()();
  assert.equal(shown(), false, 'gone once the pointer has really left');
  assert.ok(actions.some(a => a.name === 'pointer-inside'));
  document.getElementById('question').value = 'follow up';
  document.dispatchEvent(new window.Event('input'));
  assert.equal(tucked(), false, 'typing a question keeps the bars in place');
  document.getElementById('question').value = '';
  fixture.attachments = [{ id: 'a', name: 'Screen', preview: 'data:image/png;base64,' }];
  render(fixture);
  assert.equal(tucked(), false, 'queued screenshots keep the message bar');
  fixture.attachments = []; fixture.preferences.tuckControls = false; render(fixture);
  assert.equal(tucked(), false, 'the setting turns it off');
  fixture.preferences.tuckControls = true; fixture.compact = true; render(fixture);
  assert.equal(tucked(), false, 'the compact widget never tucks');
});

test('screenshot links share one row under the question', () => {
  const { document, render, fixture } = load();
  fixture.compact = false;
  fixture.session.messages = [{ role: 'user', text: 'Screenshots', images: [{ preview: 'data:a' }, { preview: 'data:b' }] }, { role: 'assistant', text: 'Answer', state: 'completed' }];
  render(fixture);
  const row = document.querySelector('.viewed-screens');
  assert.ok(row); assert.deepEqual([...row.querySelectorAll('.viewed-screen')].map(b => b.textContent), ['Image 1', 'Image 2']);
});

test('code blocks are coloured, with comments kept as their own bright tokens', () => {
  const { marked } = require('marked');
  const hljs = require('@highlightjs/cdn-assets/highlight.min.js');
  const { context } = load({ marked, hljs });
  const html = vm.runInContext('markdown(fixture)', Object.assign(context, { fixture: '```cpp\n// I cast to int because size() is unsigned\nint n = static_cast<int>(nums.size());\n```\n\n```\nfor i in range(3):\n    print("x")\n```' }));
  assert.match(html, /<span class="hljs-comment">\/\/ I cast to int because size\(\) is unsigned<\/span>/);
  assert.match(html, /<span class="hljs-type">int<\/span>/);
  assert.match(html, /<span class="hljs-keyword">for<\/span>/, 'unlabelled fences are still coloured');
  assert.match(html, /<span class="hljs-string">&quot;x&quot;<\/span>/);
});

test('code lines wrap under their own indentation, even inside multi-line comments', () => {
  const { marked } = require('marked');
  const hljs = require('@highlightjs/cdn-assets/highlight.min.js');
  const { context } = load({ marked, hljs });
  const html = vm.runInContext('markdown(fixture)', Object.assign(context, { fixture: '```cpp\nint f() {\n    /* a long\n       comment */\n    return 1;\n}\n```' }));
  const lines = html.match(/<span class="code-line indent-\d+">/g);
  assert.deepEqual(lines.map(l => +l.match(/indent-(\d+)/)[1]), [0, 4, 7, 4, 0]);
  assert.match(html, /indent-4">    <span class="hljs-comment">\/\* a long<\/span><\/span>/, 'a comment span is closed at the line end');
  assert.match(html, /indent-7"><span class="hljs-comment">       comment \*\/<\/span>/, 'and reopened on the next line');
});
