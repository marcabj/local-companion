const test=require('node:test');const assert=require('node:assert/strict');
const {defaultModes,buildRequest}=require('../src/prompts.cjs');
const harness=require('./workflow-harness.cjs');
test('Send flushes newest speech and configures mode without automatic capture',async()=>{
 const h=harness();h.run('listening=true');h.audio.flush=async()=>h.run("active().transcript.push({source:'Computer',text:'What is two plus two?',at:1})");
 await h.run('ask()');assert.equal(h.calls.length,1);assert.equal(h.captures(),0);assert.match(h.calls[0].text,/What is two plus two/);assert.match(h.calls[0].instructions,/General/);assert.equal(h.calls[0].images.length,0);assert.equal(h.run('requesting'),false);
});
test('screen-off quick reply uses active mode and selected transcript without a screenshot',async()=>{
 const h=harness();h.run("preferences.screenUse=false;modeId='sales';active().transcript=[{source:'Computer',text:'What does it cost?',at:1},{source:'Computer',text:'Unselected future line',at:2}]");
 await h.run("ask({kind:'reply',transcriptIndex:0})");assert.equal(h.captures(),0);assert.match(h.calls[0].text,/What does it cost/);assert.doesNotMatch(h.calls[0].text,/Unselected future line/);assert.match(h.calls[0].instructions,/discovery/);assert.match(h.calls[0].text,/What should I say next/);
});
test('capture failure fails the request without sending or leaving controls busy',async()=>{
 const h=harness();h.electron.desktopCapturer.getSources=async()=>{throw Error('Permission denied')};
 await assert.rejects(h.run("ask({kind:'screen'})"),/Permission denied/);assert.equal(h.calls.length,0);assert.equal(h.run('requesting'),false);assert.equal(h.run('busy'),false);
});
test('concurrent Assist cannot send duplicate requests',async()=>{
 const h=harness();let release;h.run("listening=true;active().transcript=[{at:1,source:'Me',text:'Hello'}]");h.audio.flush=()=>new Promise(r=>release=r);const first=h.run('ask()');await assert.rejects(h.run('ask()'),/Stop the current/);release();await first;assert.equal(h.calls.length,1);
});
test('ending capture drains transcription and stores completed notes separately',async()=>{
 const h=harness();h.audio.drain=async()=>h.run("active().transcript=[{source:'Computer',text:'Sam owns the launch by Friday.',at:1}]");
 await h.run("action('end-session')");assert.equal(h.captures(),0);assert.match(h.calls[0].text,/Sam owns the launch/);h.codex.emit('delta','Sam will launch by Friday.');h.codex.emit('completed',{status:'completed'});assert.equal(h.run('active().notes'),'Sam will launch by Friday.');assert.ok(h.events.some(e=>e[0]==='navigate'&&e[1]==='notes'));
});
test('notes keep early decisions beyond the live transcript window',()=>{
 const transcript=Array.from({length:120},(_,i)=>({source:'Computer',at:i,text:i===0?'EARLY DECISION: ship Monday.':'Later discussion '+('a'.repeat(300))}));
 const result=buildRequest({kind:'notes',session:{transcript},mode:defaultModes()[0]});assert.match(result.prompt,/EARLY DECISION/);assert.equal(result.context.omittedTranscriptSegments,0);
});
test('mode reference data is structured and omission is explicit',()=>{
 const mode=defaultModes()[0];mode.files=[{name:'resume.txt',text:'Built a search tool.'}];const result=buildRequest({session:{transcript:Array.from({length:1000},()=>({at:1,source:'Me',text:'x'.repeat(300)}))},mode});assert.match(result.instructions,/Built a search tool/);assert.ok(result.context.omittedTranscriptSegments>0);assert.equal(result.context.files[0],'resume.txt');
});

test('mode migration upgrades untouched interview prompts and preserves customized context',()=>{
 const {upgradeModes,defaultModes}=require('../src/prompts.cjs');
 const original='Help formulate clear answers grounded in the supplied resume, job description and actual experience. Use natural spoken language. Never invent projects, metrics or credentials. State missing personal evidence briefly.';
 const saved=[{id:'interview',instructions:original,context:'My real background',files:[{name:'resume.txt',text:'My experience'}]},{id:'coding',instructions:'My custom instructions'}];
 const next=upgradeModes(saved);assert.equal(next[0].instructions,defaultModes().find(m=>m.id==='interview').instructions);assert.match(next[0].instructions,/current interview question/);assert.equal(next[0].context,saved[0].context);assert.deepEqual(next[0].files,saved[0].files);assert.equal(next[1].instructions,'My custom instructions');
});

test('coding mode upgrades from previous built-in texts and gives brute force and optimized together',()=>{
 const {upgradeModes,defaultModes}=require('../src/prompts.cjs');
 const previous='Help solve the current coding problem using the visible statement, typed request and relevant conversation. State a necessary assumption when a constraint is missing. Give a brief explanation of the algorithm, then readable code in the requested or visible editor language. Explain time and auxiliary space complexity, including output costs when material. Consider empty inputs, boundary values and a representative example. Distinguish reasoning about code from actually running it. For debugging, identify the failing condition and show the smallest clear correction. For follow-ups, adapt the existing approach only when it remains relevant. Prefer correctness and clear reasoning over an elaborate answer.';
 const next=upgradeModes([{id:'coding',instructions:previous},{id:'assessment',instructions:previous}]);
 const current=defaultModes().find(m=>m.id==='coding').instructions;
 assert.equal(next[0].instructions,current);
 assert.equal(next[1].instructions,previous);
 for(const part of [/give both solutions in one answer/,/## Brute force/,/## Optimized/,/simplest realistic optimal solution/,/directly above the line it explains/,/static_cast<int>/,/explain a technical concept directly/]) assert.match(current,part);
 assert.equal(upgradeModes([{id:'coding',instructions:"Coding interview rehearsal. My goal is to ace the interview: show clear thinking, communicate every decision, write correct code and test it. Write everything as words I say aloud, in first person (\"So I'll…\", \"I'm using…\"), natural and concise, without wrapping it in quotation marks. Answer each new coding problem in two parts and give only Part 1 until I ask for Part 2.\n\nPart 1, brute force:\n**Problem**: restate it in 2–3 spoken sentences: the input, the output and the catch. Then give the one or two clarifying questions worth asking the interviewer (such as duplicates, empty input or output order), each with the assumption I'll use if they don't say.\n**Approach**: the brute-force idea in one sentence, then numbered steps saying what the code will do.\n**Why it works**: one or two sentences I say before I start coding.\n**Code**: in the language of the visible editor, or Python if none is visible. Handle edge cases in the code. Put a comment at the end of each line that does real work, on the same line, never on its own line above it, saying what the line does and why it's needed in this problem. When a line creates a data structure, the comment says why that structure fits and what it costs or saves, e.g. \"a set, because I only need fast membership checks, and each check is O(1)\"; mention costs on other lines only when they matter. Leave boilerplate such as the class or function signature uncommented. Word comments so I can say them while typing. Use straight ASCII quotes in all code.\n**Edge cases**: one spoken sentence on which edge cases the code handles and how.\n**Complexity**: time and space in simple Big-O as I'd say it aloud (like O(n·k log k), with n and k defined), one short spoken sentence each with the reason. Skip trivial special cases like empty strings. No LaTeX.\n**Walkthrough**: at the bottom, trace the problem's own example to its final output in a few short lines, showing how the key variables change.\n**Bottleneck**: one spoken sentence naming what makes the brute force slow and the idea that removes it, so I can show I see the optimization coming.\nEnd with exactly: Say **next** for the optimized version.\n\nPart 2, optimized (when I reply \"next\", \"opt\" or similar): use the standard optimized approach: the first well-known improvement over the brute force that most strong candidates would present, with clear code. It doesn't need to be the best possible. When an asymptotically faster, more space-saving or cleverer approach exists (such as bucket counting instead of a heap, or reusing memory in place instead of a helper array), give the standard one and keep the better one for the one-line mention. Use the same sections except **Problem**, which I already said, and **Bottleneck**, with these differences: **Approach** starts with what the brute force wastes and how this avoids it, then gives the plan as numbered plain-language steps, not pseudocode; **Code** comments every line that does real work. If a faster approach exists, name it in one line after the walkthrough.\n\nLater questions: when I send an interviewer's follow-up, an error or a test failure, keep the current problem and answer in the same spoken style, showing only the code that changes. Never claim code was run.\n\nQuestions that are not coding problems: explain a technical concept directly when the question calls for one. Give the answer itself in the first sentence, with no preamble, then only the detail needed to support it. For behavioral or personal questions, use my supplied background and never invent experience."}])[0].instructions,current);
 assert.equal(upgradeModes([{id:'coding',instructions:"Coding interview rehearsal. My goal is to ace the interview: show clear thinking, communicate every decision, write correct code and test it. Write everything as words I say aloud, in first person (\"So I'll…\", \"I'm using…\"), natural and concise, without wrapping it in quotation marks. I must be able to explain every line correctly just by reading the code and its comments.\n\nFor a new coding problem, give both solutions in one answer, in this order:\n\n**Problem**: restate it in 2–3 spoken sentences: the input, the output and the catch. Then the one or two clarifying questions worth asking (such as duplicates, empty input or output order), each with the assumption I'll use if they don't say. Treat a \"follow-up\" in the statement (such as \"can you do it in O(1) space?\") as an optional extension, not a requirement, unless the statement says the solution must meet it.\n\n## Brute force\n**Approach**: the idea in one sentence, then numbered steps saying what the code will do.\n**Why it works**: one or two sentences.\n**Edge cases**: one spoken sentence on the edge cases and how the code will handle them.\n**Code**: then the code (see Code rules).\n**Complexity**: time and space in simple Big-O as I'd say it aloud (like O(n log n), with n defined), one short spoken sentence each with the reason. No LaTeX.\n**Bottleneck**: one sentence naming what makes it slow and the idea that removes it, consistent with the required constraints.\n\n## Optimized\nUse the standard optimized approach: the first well-known improvement over the brute force that most strong candidates would present, with clear code. It doesn't need to be the best possible. When an asymptotically faster, more space-saving or cleverer approach exists (such as bucket counting instead of a heap, or an in-place trick instead of a helper structure), give the standard one and keep the better one for a one-line mention at the end.\n**Approach**: what the brute force wastes and how this avoids it, then numbered plain-language steps, not pseudocode.\n**Why it works**, **Edge cases**, **Code** and **Complexity** as above.\n**Walkthrough**: trace the problem's own example through this code to the final output in a few short lines, showing how the key variables change.\nEnd with the one-line mention of the better approach, if there is one, and whether it meets any follow-up in the statement.\n\nCode rules: write in the language of the visible editor, or Python if none is visible, inside the given starter signature. Use straight ASCII quotes. Put each comment on its own line directly above the line it explains, never at the end of a line. Every line that does work gets a comment saying what it does and why the problem needs it. The comment also explains any language detail an interviewer could ask about: casts and types (for example, static_cast<int>(nums.size()) because size() returns an unsigned size_t, so size() - 1 would wrap around on an empty vector), passing by reference instead of copying, the data structure chosen and its cost (for example, a set because I only need O(1) membership checks), library calls, loop bounds and starting values, return values and sentinels. For the given signature, comment only what is worth saying, such as why the input is passed by reference. Skip comments for closing braces and access labels.\n\nLater questions: when I send an interviewer's follow-up, an error or a test failure, keep the current problem and answer in the same spoken style, showing only the code that changes, with the same comment rules. Never claim code was run.\n\nQuestions that are not coding problems: explain a technical concept directly when the question calls for one. Give the answer itself in the first sentence, with no preamble, then only the detail needed to support it. For behavioral or personal questions, use my supplied background and never invent experience."}])[0].instructions,current);
});


test('privacy toggle remains available while answering and listening, without hiding',async()=>{
  const h=harness();
  h.run("busy=true;listening=true;preferences.contentProtection=false;win.hide=()=>{throw Error('Must stay visible')};privacy={apply(p){if(typeof p.contentProtection!=='boolean')throw Error('Invalid privacy state')},state(){return {}}}");
  await h.run("action('toggle-privacy')");assert.equal(h.run('preferences.contentProtection'),true);
  await h.run("action('toggle-privacy')");assert.equal(h.run('preferences.contentProtection'),false);
  assert.equal(h.run('busy'),true);assert.equal(h.run('listening'),true);
});


test('latest spoken question flushes speech without capturing or consuming queued images',async()=>{
 const h=harness();h.run("listening=true;preferences.screenUse=true;active().threadId='screen-thread';active().attachments=[{id:'queued',path:'/queued.png',preview:'image',name:'Screen'}];win.hide=()=>{throw Error('Panel must stay visible')}");
 h.audio.flush=async()=>h.run("active().transcript.push({source:'Computer',text:'What is a database index?',at:1})");
 await h.run("ask({kind:'latest'})");
 assert.equal(h.captures(),0);assert.equal(h.calls[0].images.length,0);assert.equal(h.calls[0].threadId,'screen-thread');
 assert.match(h.calls[0].text,/What is a database index/);assert.doesNotMatch(h.calls[0].text,/Answer only/);
 assert.equal(h.run('listening'),true);assert.equal(h.run('active().attachments[0].path'),'/queued.png');
 h.codex.emit('thread','screen-thread');assert.equal(h.run('active().threadId'),'screen-thread');
});
test('latest question requires transcript rather than guessing from screen or references',async()=>{
 const h=harness();h.run("currentMode().context='My resume';active().attachments=[{id:'queued',path:'/queued.png'}]");
 await assert.rejects(h.run("ask({kind:'latest'})"),/transcript|Listen/i);assert.equal(h.calls.length,0);assert.equal(h.captures(),0);
});


test('global Send shortcut dispatches the composer without taking a screenshot',async()=>{
 const h=harness();h.run("active().transcript=[{source:'Computer',text:'What is two plus two?',at:1}];registerShortcuts(DEFAULT_SHORTCUTS)");
 await h.shortcuts.get('Control+Alt+Return')();
 assert.equal(h.calls.length,0);assert.equal(h.captures(),0);assert.ok(h.events.some(e=>e[0]==='command'&&e[1]==='assist'));
});

test('screenshot after voice continues the same conversation without resending consumed speech',async()=>{
 const h=harness();h.run("listening=true;active().transcript=[{source:'Computer',text:'What is the difference between a stack and a queue?',at:1}];active().threadId='contaminated-screen-thread';active().notes='Earlier stack versus queue discussion';");
 await h.run("ask({kind:'latest'})");h.codex.emit('thread','audio-thread');h.codex.emit('completed',{status:'completed'});
 await h.run("ask({kind:'screen'})");
 const request=h.calls[1];assert.equal(request.images.length,1);assert.equal(h.captures(),1);
 assert.doesNotMatch(request.text,/stack|queue/i,'Screen action must not resend the unrelated spoken question or session notes');
 assert.equal(request.threadId,'audio-thread','A screenshot continues the same conversation');
 assert.equal(h.run('listening'),true);
});

test('queued screen capture ignores slow ASR; send includes mode references and anchors followups',async()=>{
 const h=harness();h.run("listening=true;audioBusy=true;currentMode().context='Use clear code';currentMode().files=[{name:'requirements.txt',text:'Prefer iterative solutions'}]");
 h.audio.flush=async()=>{throw Error('Capture must not wait for audio')};
 await h.run("action('screen')");assert.equal(h.calls.length,0);assert.equal(h.captures(),1);
 h.run('listening=false;audioBusy=false');await h.run("ask({text:'Explain the complexity too'})");
 assert.equal(h.calls[0].text,'Explain the complexity too');assert.match(h.calls[0].instructions,/Prefer iterative solutions/);
 h.codex.emit('thread','same-thread');h.codex.emit('completed',{status:'completed'});
 await h.run("ask({text:'Explain the base case'})");assert.equal(h.calls[1].threadId,'same-thread');
});

test('answer speed is explicit, validated and independent of reasoning effort',async()=>{
 const h=harness();h.run("models[0].serviceTiers=[{id:'priority',name:'Fast',description:'2x speed, increased usage'}];active().transcript=[{source:'Computer',text:'Question',at:1}]");
 await h.run("action('answer-model',{serviceTier:'priority',effort:'low'})");
 await h.run("ask({kind:'latest'})");assert.equal(h.calls[0].serviceTier,'priority');assert.equal(h.calls[0].effort,'low');
 h.codex.emit('completed',{status:'completed'});
 await h.run("action('answer-model',{serviceTier:'default'})");await h.run("ask({text:'Follow up'})");assert.equal(h.calls[1].serviceTier,'default');
 h.codex.emit('completed',{status:'completed'});
 await assert.rejects(h.run("action('answer-model',{serviceTier:'unavailable'})"),/not available/);
 h.run("selectedServiceTier='priority';models.push({model:'standard-only',supportedReasoningEfforts:[{reasoningEffort:'low'}]})");
 await h.run("action('answer-model',{model:'standard-only'})");assert.equal(h.run('selectedServiceTier'),'default');
});

test('combined screen and transcript flushes newest speech, forces a fresh image and preserves listening',async()=>{
 const h=harness();h.run("listening=true;preferences.screenUse=false;active().attachments=[{id:'queued',path:'/queued.png'}];active().threadId='old-screen-thread';registerShortcuts(DEFAULT_SHORTCUTS)");
 h.audio.flush=async()=>h.run("active().transcript.push({source:'Computer',text:'Explain the complexity of the solution on screen',at:1})");
 await h.shortcuts.get('Control+Alt+\\')();assert.ok(h.events.some(e=>e[0]==='command'&&e[1]==='screen-transcript'));
 await h.run("ask({kind:'screen-transcript',text:'Keep it concise'})");
 assert.equal(h.captures(),1);assert.equal(h.calls[0].images.length,2);assert.equal(h.calls[0].images[0],'/queued.png');
 assert.match(h.calls[0].text,/Explain the complexity/);assert.match(h.calls[0].text,/Keep it concise/);assert.doesNotMatch(h.calls[0].text,/Solve the task/);
 assert.equal(h.calls[0].threadId,'old-screen-thread');assert.equal(h.run('listening'),true);
 assert.equal(h.run('active().messages[0].context.transcriptCount'),1);
});
test('combined action does not send an incomplete request on audio or screenshot failure',async()=>{
 const h=harness();h.run('listening=true');h.audio.flush=async()=>{throw Error('Audio flush failed')};
 await assert.rejects(h.run("ask({kind:'screen-transcript'})"),/Audio flush failed/);assert.equal(h.calls.length,0);assert.equal(h.captures(),0);
 h.run("listening=false;active().transcript=[{source:'Computer',text:'Describe this',at:1}]");h.electron.desktopCapturer.getSources=async()=>{throw Error('Screen unavailable')};
 await assert.rejects(h.run("ask({kind:'screen-transcript'})"),/Screen unavailable/);assert.equal(h.calls.length,0);
});

test('screen-only punctuation shortcut dispatches screen without transcript',async()=>{
 const h=harness();h.run('registerShortcuts(DEFAULT_SHORTCUTS)');
 await h.shortcuts.get("Control+Alt+'")();
 assert.deepEqual(h.events.filter(e=>e[0]==='command'),[['command','screen']]);
 assert.equal(h.shortcuts.has('Control+Alt+S'),false);assert.equal(h.shortcuts.has('Control+Alt+A'),false);
});

test('global Send shortcut submits queued images without text, speech or a fresh capture',async()=>{
 const h=harness();h.run("active().attachments=[{id:'queued',path:'/queued.png'}];registerShortcuts(DEFAULT_SHORTCUTS)");
 await h.shortcuts.get('Control+Alt+Return')();
 // Follow the renderer command through the normal composer send path.
 for(const [channel,command] of h.events) if(channel==='command'&&command==='assist') await h.run("ask({kind:'assist',text:active().draft||''})");
 assert.equal(h.calls.length,1,'The Send shortcut must submit an image-only message');
 assert.deepEqual(Array.from(h.calls[0].images),['/queued.png']);assert.equal(h.captures(),0);
 assert.equal(h.run('active().attachments.length'),0);
});

test('Transcribe mode only toggles; Send replaces queued images with their transcription in the current chat',async()=>{
 const h=harness();h.run("preferences.screenUse=true;listening=true;active().messages=[{role:'user',text:'Old question'},{role:'assistant',text:'Old answer',state:'completed'}];active().threadId='old-thread';registerShortcuts(DEFAULT_SHORTCUTS)");
 h.audio.flush=async()=>h.run("if(!active().transcript.length)active().transcript.push({source:'Computer',text:'Can you walk me through it?',at:1})");
 await h.shortcuts.get('Control+Alt+T')();
 assert.equal(h.run('preferences.transcribeMode'),true);assert.equal(h.captures(),0);assert.equal(h.calls.length,0);
 h.run("active().attachments=[{id:'a',path:'/a.png'},{id:'b',path:'/b.png'}]");
 const chatId=h.run('activeId');const transcription='Question 3\n\n```python\ndef f(x):\n    return x\n```';
 h.codex.ask=async request=>{h.calls.push(request);if(h.calls.length===1)setImmediate(()=>{h.codex.emit('thread','hidden-thread');h.codex.emit('delta',transcription);h.codex.emit('completed',{status:'completed'});});};
 await h.run("action('ask',{kind:'assist',text:'Use Python'})");
 assert.equal(h.captures(),0);assert.equal(h.calls.length,2);
 const [hidden,prompt]=h.calls;
 assert.equal(hidden.threadId,null);assert.match(hidden.instructions,/Transcribe the text visible/);assert.doesNotMatch(hidden.instructions,/General/);
 assert.deepEqual(Array.from(hidden.images),['/a.png','/b.png']);assert.equal(hidden.smart,false);assert.doesNotMatch(hidden.text,/Use Python/);
 assert.equal(prompt.threadId,'old-thread');assert.equal(prompt.images.length,0);assert.match(prompt.instructions,/General/);
 assert.equal(prompt.text,'Transcript:\nComputer: Can you walk me through it?\n\nScreen transcription:\n'+transcription+'\n\nUse Python');
 assert.equal(h.run('activeId'),chatId);assert.equal(h.run('active().messages.length'),4);assert.equal(h.run('active().messages[2].text'),'Use Python\n\n'+transcription);
 assert.equal(h.run('active().attachments.length'),0);assert.equal(h.run('active().threadId'),'old-thread');assert.equal(h.run('active().sentTranscriptKeys.length'),1);
 assert.equal(h.run('transcription'),null);assert.equal(h.run('requesting'),false);
 // Sends without queued images are ordinary messages, with no extra transcription request.
 h.codex.emit('completed',{status:'completed'});await h.run("action('ask',{kind:'assist',text:'Explain the complexity'})");
 assert.equal(h.calls.length,3);assert.equal(h.calls[2].text,'Explain the complexity');
 h.codex.emit('completed',{status:'completed'});await h.shortcuts.get('Control+Alt+T')();assert.equal(h.run('preferences.transcribeMode'),false);
});
test('stopped or empty transcription keeps the chat and queued images without prompting',async()=>{
 for(const [turn,delta,error] of [[{status:'interrupted'},'partial',/transcription stopped/],[{status:'completed'},'  ',/No text was found/]]) {
  const h=harness();h.run("preferences.transcribeMode=true;active().messages=[{role:'user',text:'Old'}];active().attachments=[{id:'queued',path:'/queued.png'}]");const oldId=h.run('activeId');
  h.codex.ask=async request=>{h.calls.push(request);setImmediate(()=>{h.codex.emit('delta',delta);h.codex.emit('completed',turn);});};
  await assert.rejects(h.run("action('ask',{kind:'assist'})"),error);
  assert.equal(h.calls.length,1);assert.equal(h.captures(),0);assert.equal(h.run('activeId'),oldId);assert.equal(h.run('active().attachments.length'),1);
  assert.equal(h.run('active().messages.length'),1);assert.equal(h.run('busy'),false);assert.equal(h.run('requesting'),false);
 }
});

test('at startup a shortcut taken by another app leaves the others working and is named',async()=>{
 const h=harness();const register=h.electron.globalShortcut.register;
 h.electron.globalShortcut.register=(key,handler)=>key==='Control+Alt+L'?false:register(key,handler);
 await assert.rejects(h.run('registerShortcuts(DEFAULT_SHORTCUTS,{partial:true})'),/Control\+Alt\+L is used by another app/);
 assert.equal(h.shortcuts.has('Control+Alt+Return'),true);assert.equal(h.shortcuts.has('Control+Alt+L'),false);
 await assert.rejects(h.run('registerShortcuts(DEFAULT_SHORTCUTS)'),/Control\+Alt\+L is unavailable/);
 assert.equal(h.shortcuts.size,0);
});

test('on Windows show/hide uses Ctrl+Alt+Space and falls back to Ctrl+Alt+H when another app holds Space',async()=>{
 const h=harness({platform:'win32'});const register=h.electron.globalShortcut.register;
 h.electron.globalShortcut.register=(key,handler)=>key==='Control+Alt+Space'?false:register(key,handler);
 assert.equal(h.run('DEFAULT_SHORTCUTS.visibility'),'Control+Alt+Space');
 await h.run('registerShortcuts(DEFAULT_SHORTCUTS,{partial:true})');
 assert.equal(h.shortcuts.has('Control+Alt+H'),true);assert.match(h.run('status'),/show\/hide is on Ctrl\+Alt\+H/);
});
