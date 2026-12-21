const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./workflow-harness.cjs');

test('compact panel grows for the live strip and keeps the remembered width', () => {
  const h = harness();
  const sizes = JSON.parse(h.run("globalThis.sizes=[];win.setSize=(w,h)=>sizes.push([w,h]);preferences.panelSize={width:820,height:640};setCompact(true);listening=true;setCompact(true);listening=false;setCompact(false);JSON.stringify(sizes)"));
  assert.deepEqual(sizes, [[820, 104], [820, 138], [820, 640]]);
});

test('resizing clamps to the screen and saves only when the drag ends', async () => {
  const h = harness();
  h.run("globalThis.sizes=[];win.setSize=(w,h)=>sizes.push([w,h]);compact=false;");
  await h.run("action('resize-panel',{width:300,height:5000})");
  assert.deepEqual(JSON.parse(h.run('JSON.stringify(sizes)')), [[600, 1000]]);
  assert.deepEqual(JSON.parse(h.run('JSON.stringify(preferences.panelSize)')), { width: 690, height: 500 }, 'not saved mid-drag');
  await h.run("action('resize-panel',{width:900,height:700,done:true})");
  assert.deepEqual(JSON.parse(h.run('JSON.stringify(preferences.panelSize)')), { width: 900, height: 700 });
  h.run("compact=true;sizes.length=0;");
  await h.run("action('resize-panel',{width:900,height:700,done:true})");
  assert.deepEqual(JSON.parse(h.run('JSON.stringify(sizes)')), [], 'the compact widget is not resized');
});

test('reading preferences validate input and can change while an answer streams', async () => {
  const h = harness();
  h.run('busy=true');
  await h.run("action('preferences',{textSize:'large',panelOpacity:0.2,focusView:false})");
  const p = JSON.parse(h.run('JSON.stringify(preferences)'));
  assert.equal(p.textSize, 'large'); assert.equal(p.panelOpacity, .5); assert.equal(p.focusView, false);
  await assert.rejects(h.run("action('preferences',{smart:true})"), /Wait for the answer/);
  await h.run("action('preferences',{textSize:'huge',panelOpacity:'x'})");
  assert.equal(h.run('preferences.textSize'), 'large'); assert.equal(h.run('preferences.panelOpacity'), .5);
});

test('Reading menu reflects the current text size, background and focus settings', () => {
  const h = harness();
  h.run("preferences.textSize='small';preferences.panelOpacity=.85;preferences.focusView=true;");
  const items = JSON.parse(h.run('JSON.stringify(readingMenu().map(({label,checked,type})=>({label,checked,type})))'));
  const checked = items.filter(i => i.checked).map(i => i.label);
  assert.deepEqual(checked, ['Small', 'Solid', 'Focus on latest answer', 'Hide controls while reading']);
});

test('default preferences turn on focus view and medium text', () => {
  const p = JSON.parse(harness().run('JSON.stringify(preferences)'));
  assert.equal(p.focusView, true); assert.equal(p.textSize, 'medium'); assert.equal(p.panelOpacity, .68);
  assert.deepEqual(p.panelSize, { width: 690, height: 500 });
});

test('an edge resize of the expanded panel is remembered; the compact widget is not', () => {
  const h = harness();
  h.run("win.getSize=()=>[760,620];compact=false;rememberPanelSize();");
  assert.deepEqual(JSON.parse(h.run('JSON.stringify(preferences.panelSize)')), { width: 760, height: 620 });
  h.run("win.getSize=()=>[760,104];compact=true;rememberPanelSize();");
  assert.deepEqual(JSON.parse(h.run('JSON.stringify(preferences.panelSize)')), { width: 760, height: 620 });
});

test('the pointer check covers the panel and any open menu', async () => {
  const h = harness();
  h.run("win.isVisible=()=>true;win.getBounds=()=>({x:100,y:100,width:690,height:500});");
  h.run("screen.getCursorScreenPoint=()=>({x:400,y:590})");
  assert.equal(await h.run("action('pointer-inside')"), true);
  h.run("screen.getCursorScreenPoint=()=>({x:400,y:620})");
  assert.equal(await h.run("action('pointer-inside')"), false);
  h.run("openMenus=1");
  assert.equal(await h.run("action('pointer-inside')"), true, 'a menu opened from the toolbar keeps it showing');
  assert.equal(h.run('preferences.tuckControls'), true, 'on by default');
  await h.run("busy=true;action('preferences',{tuckControls:false})");
  assert.equal(h.run('preferences.tuckControls'), false, 'can change while an answer streams');
});
