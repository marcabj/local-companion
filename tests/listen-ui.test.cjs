const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');

test('answer chip routes through app actions and remains available when the backend is disconnected',async()=>{
 const {window,document}=parseHTML(fs.readFileSync(require.resolve('../src/index.html'),'utf8'));const actions=[];
 window.companion={action:async(name,value)=>{actions.push({name,value});return {ok:true}},onState(){},onLevel(){},snapshot:async()=>({})};
 const context=vm.createContext({window,document,console,setTimeout,clearTimeout,marked:{parse:s=>s},DOMPurify:{sanitize:s=>s}});
 vm.runInContext(fs.readFileSync(require.resolve('../src/renderer.js'),'utf8'),context);
 const h=require('./workflow-harness.cjs')();const fixture=JSON.parse(h.run('JSON.stringify(snapshot())'));
 fixture.selectedProvider='claude';fixture.connected=false;fixture.models=[];fixture.selectedModel='';fixture.status='Claude disconnected';
 context.fixture=fixture;vm.runInContext('render(fixture)',context);
 assert.equal(document.getElementById('answer-label').textContent,'Claude · offline');
 assert.equal(document.getElementById('answer-toggle').disabled,false,'switching provider stays possible while disconnected');
 assert.equal(document.getElementById('provider-toggle'),null,'provider and model share one chip');
 assert.equal(document.getElementById('model-toggle'),null);
 await document.getElementById('answer-toggle').onclick();assert.equal(actions.at(-1).name,'choose-answer');
 assert.equal(document.getElementById('settings'),null,'settings live in the Dashboard, not the panel');
});

test('Listen starts background capture without opening a different view', async () => {
  const { window, document } = parseHTML(fs.readFileSync(require.resolve('../src/index.html'), 'utf8'));
  document.body.classList.add('compact');
  const actions = [];
  window.companion = {
    action: async (name, value) => {
      actions.push(name);
      if (name === 'compact') document.body.classList.toggle('compact', value);
      return { ok: true };
    },
    onState() {}, onLevel() {}, snapshot: async () => ({}),
  };
  const context = vm.createContext({ window, document, console, setTimeout, clearTimeout, setInterval, clearInterval });
  vm.runInContext(fs.readFileSync(require.resolve('../src/renderer.js'), 'utf8'), context);
  vm.runInContext('state = { compact: true, listening: false, audioBusy: false };', context);
  await document.getElementById('listen').onclick();
  assert.equal(document.body.classList.contains('compact'), true, 'Listening must not interrupt the current layout');
  assert.equal(document.getElementById('transcript').hidden, true);
  assert.deepEqual(actions,['listen']);
  assert.ok(actions.includes('listen'), 'The real capture action must still run');
});

test('blank input submits the current composer and transcript rows submit their selected index', async()=>{
 const {window,document}=parseHTML(fs.readFileSync(require.resolve('../src/index.html'),'utf8'));
 const actions=[];window.companion={action:async(name,value)=>{actions.push({name,value});return {ok:true}},onState(){},onLevel(){},snapshot:async()=>({})};
 const context=vm.createContext({window,document,console,setTimeout,clearTimeout});
 vm.runInContext(fs.readFileSync(require.resolve('../src/renderer.js'),'utf8'),context);
 vm.runInContext("state={busy:false,requesting:false,compact:true};",context);
 await document.getElementById('ask-form').onsubmit({preventDefault(){}});
 assert.equal(actions.find(a=>a.name==='ask').value.kind,'assist');assert.equal(actions.find(a=>a.name==='ask').value.text,'');
 actions.length=0;document.getElementById('transcript-lines').innerHTML='<button data-transcript="3">A question</button>';
 document.getElementById('transcript-lines').onclick({target:document.querySelector('[data-transcript]')});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(actions.find(a=>a.name==='ask').value.transcriptIndex,3);
});

 test('Screen queues a screenshot and preserves the typed draft',async()=>{
 const {window,document}=parseHTML(fs.readFileSync(require.resolve('../src/index.html'),'utf8'));
 const actions=[];window.companion={action:async(name,value)=>{actions.push({name,value});return {ok:true}},onState(){},onLevel(){},snapshot:async()=>({})};
 const context=vm.createContext({window,document,console,setTimeout,clearTimeout});
 vm.runInContext(fs.readFileSync(require.resolve('../src/renderer.js'),'utf8'),context);
 vm.runInContext("state={busy:false,requesting:false,compact:true};",context);
 document.getElementById('question').value='Explain this code';await document.getElementById('screen').onclick();
 assert.deepEqual(actions,[{name:'screen',value:undefined}]);
 assert.equal(document.getElementById('question').value,'Explain this code');
 });


test('privacy button toggles protection without hiding and renders eye or incognito', async () => {
  const {window,document}=parseHTML(fs.readFileSync(require.resolve('../src/index.html'),'utf8'));
  const actions=[];
  window.companion={action:async name=>{actions.push(name);return {ok:true}},onState(){},onLevel(){},snapshot:async()=>({})};
  const context=vm.createContext({window,document,console,setTimeout,clearTimeout});
  vm.runInContext(fs.readFileSync(require.resolve('../src/renderer.js'),'utf8'),context);
  const button=document.getElementById('privacy-toggle');
  for(const enabled of [false,true,false]) {
    vm.runInContext(`renderPrivacyToggle(${enabled})`,context);
    assert.equal(button.getAttribute('aria-pressed'),String(enabled));
    assert.equal(document.getElementById('privacy-eye').hasAttribute('hidden'),enabled);
    assert.equal(document.getElementById('privacy-incognito').hasAttribute('hidden'),!enabled);
    assert.match(button.getAttribute('aria-label'),enabled?/on/:/off/);
  }
  await button.onclick();
  assert.deepEqual(actions,['toggle-privacy']);
});


test('new turns anchor at the question; streaming and completion preserve the reading position',()=>{
 const {window,document}=parseHTML(fs.readFileSync(require.resolve('../src/index.html'),'utf8'));
 window.companion={action:async()=>({ok:true}),onState(){},onLevel(){},snapshot:async()=>({})};
 const frames=[];const context=vm.createContext({window,document,console,setTimeout,clearTimeout,requestAnimationFrame:fn=>frames.push(fn),marked:{parse:s=>s},DOMPurify:{sanitize:s=>s}});
 const content=document.getElementById('content');content.scrollHeight=3000;content.clientHeight=400;content.scrollTop=0;
 window.HTMLElement.prototype.getBoundingClientRect=function(){return {top:this===content?0:806-content.scrollTop}};
 vm.runInContext(fs.readFileSync(require.resolve('../src/renderer.js'),'utf8'),context);
 vm.runInContext("state={compact:false}; fixture={session:{id:'one',messages:[{role:'user',text:'Question'},{role:'assistant',text:'',state:'working'}]},preferences:{}};renderMessages(fixture)",context);
 while(frames.length)frames.shift()();assert.equal(content.scrollTop,800,'new question is positioned at the top');
 assert.ok(document.querySelector('[aria-label="Loading"]'));
 assert.equal(document.querySelector('[data-copy]'),null);
 const user=document.querySelector('.message.user');
 content.scrollTop=120;content.scrollHeight=3500;
 vm.runInContext("fixture.session.messages[1].text='First part and the next streamed words';renderMessages(fixture)",context);
 while(frames.length)frames.shift()();assert.equal(content.scrollTop,120,'streaming must not pull the reader down');
 assert.equal(document.querySelector('.message.user'),user,'earlier message nodes remain stable');
 assert.equal(document.querySelector('[data-copy]'),null,'copy waits for completion');
 assert.equal(document.getElementById('jump-latest').hidden,false);
 vm.runInContext("fixture.session.messages[1].state='complete';renderMessages(fixture)",context);
 assert.equal(content.scrollTop,120);assert.ok(document.querySelector('[aria-label="Copy response"]'));
 assert.ok(document.querySelector('.response-more [data-retry]'));
 vm.runInContext("fixture.session.messages.push({role:'user',text:'Next question'},{role:'assistant',text:'',state:'working'});renderMessages(fixture)",context);
 while(frames.length)frames.shift()();assert.equal(content.scrollTop,800,'the next request brings its question into view');
 assert.equal(document.querySelector('.message.assistant').style.minHeight,'','old answers release reserved viewport space');
 content.scrollHeight=content.scrollTop+content.clientHeight;
 content.dispatchEvent(new window.Event('scroll'));
 assert.equal(document.getElementById('jump-latest').hidden,true);
 vm.runInContext("showView('transcript')",context);
 assert.equal(document.getElementById('jump-latest').hidden,true);
});

test('a long question scrolls to its last lines so the answer starts in view',()=>{
 const {window,document}=parseHTML(fs.readFileSync(require.resolve('../src/index.html'),'utf8'));
 window.companion={action:async()=>({ok:true}),onState(){},onLevel(){},snapshot:async()=>({})};
 const frames=[];const context=vm.createContext({window,document,console,setTimeout,clearTimeout,requestAnimationFrame:fn=>frames.push(fn),marked:{parse:s=>s},DOMPurify:{sanitize:s=>s}});
 const content=document.getElementById('content');content.scrollHeight=3000;content.clientHeight=400;content.scrollTop=0;
 window.HTMLElement.prototype.getBoundingClientRect=function(){
  if(this===content)return {top:0};
  return {top:(this.classList.contains('assistant')?806+this.previousElementSibling.offsetHeight:806)-content.scrollTop};
 };
 vm.runInContext(fs.readFileSync(require.resolve('../src/renderer.js'),'utf8'),context);
 vm.runInContext("state={compact:false}; fixture={session:{id:'long',messages:[{role:'user',text:'Me: a long transcript'},{role:'assistant',text:'',state:'working'}]},preferences:{}};renderMessages(fixture)",context);
 Object.defineProperty(document.querySelector('.message.user'),'offsetHeight',{value:900});
 content.scrollTop=0;vm.runInContext('followLatestMessage()',context);
 assert.equal(content.scrollTop,806+900-6-100,'the last 100px of the question stay above the answer');
 assert.equal(document.querySelector('.message.assistant').style.minHeight,'282px');
});

test('screen context is a hover preview on the answer and survives streaming updates',()=>{
 const {window,document}=parseHTML(fs.readFileSync(require.resolve('../src/index.html'),'utf8'));
 window.companion={action:async()=>({ok:true}),onState(){},onLevel(){},snapshot:async()=>({})};
 const context=vm.createContext({window,document,console,setTimeout,clearTimeout,marked:{parse:s=>s},DOMPurify:{sanitize:s=>s}});
 vm.runInContext(fs.readFileSync(require.resolve('../src/renderer.js'),'utf8'),context);
 vm.runInContext("state={compact:false,session:{id:'screen',messages:[{role:'user',text:'Solve this',image:'data:image/png;base64,AA=='},{role:'assistant',text:'',state:'working'}]},preferences:{}};renderMessages(state)",context);
 assert.equal(document.querySelector('#messages img'),null,'screenshots do not take conversation space');
 const trigger=document.querySelector('.message.assistant [data-screen]');assert.equal(trigger.textContent,'Viewed screen');
 vm.runInContext("state.session.messages[1].text='The solution';renderMessages(state)",context);
 assert.equal(document.querySelector('[data-screen]'),trigger);
 vm.runInContext("state.session={id:'new',messages:[]};renderMessages(state)",context);
 assert.equal(document.getElementById('messages').children.length,0);assert.equal(document.getElementById('screen-preview').hidden,true);
});

test('combined shortcut command submits the composer text with the explicit combined action',async()=>{
 const {window,document}=parseHTML(fs.readFileSync(require.resolve('../src/index.html'),'utf8'));const actions=[];let command;
 window.companion={action:async(name,value)=>{actions.push({name,value});return {ok:true}},onCommand:fn=>command=fn,onState(){},onLevel(){},snapshot:async()=>({})};
 const context=vm.createContext({window,document,console,setTimeout,clearTimeout});vm.runInContext(fs.readFileSync(require.resolve('../src/renderer.js'),'utf8'),context);
 vm.runInContext('state={busy:false,requesting:false,compact:true}',context);document.getElementById('question').value='Use the diagram to explain his question';
 command('screen-transcript');await new Promise(resolve=>setImmediate(resolve));
 assert.equal(actions.find(a=>a.name==='ask').value.kind,'screen-transcript');assert.equal(actions.find(a=>a.name==='ask').value.text,'Use the diagram to explain his question');
 assert.equal(document.getElementById('question').value,'');
});

 test('multiple queued images can be removed individually and sent with blank text',async()=>{
 const {window,document}=parseHTML(fs.readFileSync(require.resolve('../src/index.html'),'utf8'));const actions=[];
 window.companion={action:async(name,value)=>{actions.push({name,value});return {ok:true}},onState(){},onLevel(){},snapshot:async()=>({})};
 const context=vm.createContext({window,document,console,setTimeout,clearTimeout});vm.runInContext(fs.readFileSync(require.resolve('../src/renderer.js'),'utf8'),context);
 vm.runInContext("state={busy:false,requesting:false,compact:true};renderAttachments([{id:'a',name:'Screen',preview:'data:image/png;base64,AA=='},{id:'b',name:'Screen',preview:'data:image/png;base64,AA=='}])",context);
 assert.equal(document.querySelectorAll('.attachment-chip').length,2);
 document.getElementById('attachment').onclick({target:document.querySelector('[data-remove-image="a"]')});
 assert.deepEqual(actions[0],{name:'remove-image',value:'a'});
 await document.getElementById('ask-form').onsubmit({preventDefault(){}});assert.equal(actions.find(a=>a.name==='ask').value.kind,'assist');
 });

test('typing persists the composer draft',async()=>{
 const {window,document}=parseHTML(fs.readFileSync(require.resolve('../src/index.html'),'utf8'));
 const drafts=[];window.companion={saveDraft:v=>drafts.push(v),action:async()=>({ok:true}),onState(){},onLevel(){},snapshot:async()=>({})};
 const context=vm.createContext({window,document,console,setTimeout,clearTimeout});vm.runInContext(fs.readFileSync(require.resolve('../src/renderer.js'),'utf8'),context);
 const field=document.getElementById('question');field.value='unfinished message';field.dispatchEvent(new window.Event('input',{bubbles:true}));
 assert.equal(drafts.at(-1),'unfinished message');
});

test('Send keyboard command uses the same composer action for image-only and typed messages',async()=>{
 const {window,document}=parseHTML(fs.readFileSync(require.resolve('../src/index.html'),'utf8'));const actions=[];let command;
 window.companion={action:async(name,value)=>{actions.push({name,value});return {ok:true}},onCommand:fn=>command=fn,onState(){},onLevel(){},snapshot:async()=>({})};
 const context=vm.createContext({window,document,console,setTimeout,clearTimeout});vm.runInContext(fs.readFileSync(require.resolve('../src/renderer.js'),'utf8'),context);
 vm.runInContext('state={busy:false,requesting:false,compact:true}',context);
 for(const text of ['', 'Explain these images']) {
   document.getElementById('question').value=text;command('assist');await new Promise(resolve=>setImmediate(resolve));
   const request=actions.filter(a=>a.name==='ask').at(-1).value;
   assert.equal(request.kind,'assist');assert.equal(request.text,text);assert.equal(document.getElementById('question').value,'');
 }
});
