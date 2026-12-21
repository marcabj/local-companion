const $ = id => document.getElementById(id);
function saveDraft() { window.companion.saveDraft?.($('question').value); }
document.addEventListener('input',event=>{if(event.target.id==='question')saveDraft();});
let state, currentView = 'chat', messagesKey = '', transcriptKey = '';
let displayedSession, latestTurnKey = '', pendingTurnAnchor = false;
const escape = s => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Code blocks are coloured with highlight.js: the fence's language when it names one, else a guess among common interview languages.
const CODE_LANGUAGES = ['cpp','c','python','java','javascript','typescript','csharp','go','kotlin','swift','rust','sql','bash'];
function highlightCode(code, lang) {
  if (typeof hljs === 'undefined') return null;
  const language = (lang || '').trim().split(/\s/)[0].toLowerCase();
  try { return language && hljs.getLanguage(language) ? hljs.highlight(code, { language, ignoreIllegals: true }).value : hljs.highlightAuto(code, CODE_LANGUAGES).value; }
  catch { return null; }
}
// Splits highlighted HTML into one span per source line, closing and reopening colour spans
// that cross a line break, so each line can wrap under its own indentation.
function codeLines(html, text) {
  const lines = [], open = []; let line = '';
  for (const [token] of html.matchAll(/<span[^>]*>|<\/span>|\n|[^<\n]+/g)) {
    if (token === '\n') { lines.push(line + '</span>'.repeat(open.length)); line = open.join(''); }
    else { if (token.startsWith('<span')) open.push(token); else if (token === '</span>') open.pop(); line += token; }
  }
  lines.push(line);
  const source = text.split('\n');
  return lines.map((content, i) => {
    const indent = Math.min(32, (source[i] || '').match(/^[ \t]*/)[0].replace(/\t/g, '    ').length);
    return `<span class="code-line indent-${indent}">${content || ' '}</span>`;
  }).join('');
}
if (typeof marked !== 'undefined' && typeof marked.use === 'function') marked.use({ renderer: { code({ text, lang }) {
  const coloured = highlightCode(text, lang);
  return coloured === null ? false : `<pre><code class="hljs">${codeLines(coloured, text)}</code></pre>\n`;
} } });
const markdown = text => DOMPurify.sanitize(marked.parse(text || ''), { FORBID_TAGS: ['img', 'iframe', 'style', 'form', 'input'] });
async function act(name, value) { return window.companion.action(name, value); }
function showView(name) { $('view-nav').hidden=name==='chat';$('view-title').textContent=({transcript:'Transcript',notes:'Notes'})[name]||''; if(currentView!==name) $('content').scrollTop=0; currentView = name; act('view',name); for (const el of document.querySelectorAll('.view')) el.hidden = el.id !== name; for (const el of document.querySelectorAll('[data-view]')) el.classList.toggle('selected', el.dataset.view === name); hideScreenPreview(); renderTuck(); if(name==='chat')followLatestMessage(); else updateMessageScroll(); }
function renderPrivacyToggle(enabled) {
  const button = $('privacy-toggle');
  const label = enabled ? 'Privacy mode on · Click to disable' : 'Privacy mode off · Click to enable';
  button.setAttribute('aria-pressed', String(enabled));
  button.setAttribute('aria-label', label); button.title = label;
  button.classList.toggle('active', enabled);
  $('privacy-eye').toggleAttribute('hidden', enabled); $('privacy-incognito').toggleAttribute('hidden', !enabled);
}
function render(s) {
  const expanding = state?.compact && !s.compact;
  if(s.session?.id && s.session.id!==state?.session?.id) $('question').value=s.session.draft||'';
  state = s;
  renderPrivacyToggle(!!s.preferences.contentProtection);
  document.body.classList.toggle('compact', s.compact);
  renderReading(s.preferences);
  renderAnswerChip(s);
  renderStatusLight(s);
  $('error').hidden = !s.problem; $('error').querySelector('span').textContent = s.problem;
  $('send').hidden = s.busy; $('stop').hidden = !s.busy;
  $('send').disabled = !s.connected || s.requesting || s.capturing; $('send').title = 'Send message, attached images and new speech'+(s.preferences.shortcuts?.assist?' · '+keyLabel(s.preferences.shortcuts.assist,s.platform):'');
  $('screen').disabled=s.requesting || s.capturing;
  $('question').placeholder=s.transcribing?'Transcribing screenshots…':s.preferences.transcribeMode?'Transcribe mode · queued screenshots are sent as text':'Message, attach screenshots, or send new speech';
  const screenShortcut=s.preferences.shortcuts?.screenshot;
  $('screen').title='Attach screenshot'+(screenShortcut?' · '+keyLabel(screenShortcut,s.platform)+(screenShortcut==="Control+Alt+'"?' (è on Canadian–CSA)':''):'');
  $('active-mode').textContent=(s.modes?.find(m=>m.id===s.modeId)?.name || 'General')+(s.preferences.transcribeMode?' · Transcribe':'');
  $('end-session').disabled=s.busy||s.requesting||s.audioBusy||(!s.listening&&!s.session.transcript.length);
  for(const button of document.querySelectorAll('[data-action]')) button.disabled=s.busy||s.requesting||!s.connected;
  $('mode-toggle').disabled=s.busy || s.requesting;
  renderNotes(s);
   $('image').disabled = s.requesting || s.capturing;
  $('listen').disabled = s.audioBusy; $('listen').classList.toggle('active', s.listening);
  $('listen').classList.toggle('loading', s.audioBusy);
  const listenLabel = s.audioBusy ? 'Starting…' : s.listening ? 'Pause' : 'Listen';
  $('listen').querySelector('span').textContent = listenLabel;
  $('listen').setAttribute('aria-label', listenLabel); $('listen').title = listenLabel;
  $('meters').hidden = !s.listening;
  $('transcript-empty-title').textContent = s.audioBusy ? (s.preferences?.speechToText === 'codex' ? 'Preparing Codex dictation…' : 'Preparing local transcription…') : s.listening ? 'Listening…' : 'Ready to listen';
  $('transcript-empty-hint').textContent = s.audioBusy ? (s.preferences?.speechToText === 'codex' ? 'Connecting to Codex dictation and opening your audio inputs.' : 'Loading Parakeet and opening your audio inputs.') : 'Play a video or speak. Words appear here after a short pause.';
  updateCaptureStatus();
  renderAttachments(s.attachments || []);
  renderLive(s);
  renderTuck();
  $('transcript-count').textContent = s.session.transcript.length || '';
  renderMessages(s);
  maybeGlow(s);
  if (expanding) followLatestMessage();
  updateMessageScroll();
  const tk = JSON.stringify(s.session.transcript);
  if (tk !== transcriptKey) {
    const nearBottom = $('content').scrollHeight - $('content').scrollTop - $('content').clientHeight < 100;
    $('transcript').querySelector('.empty').hidden = s.session.transcript.length > 0;
    $('transcript-lines').innerHTML = s.session.transcript.map((t,i) => `<article class="transcript-line"><div class="who">${escape(t.source)}<time>${new Date(t.at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time></div><button class="transcript-text" data-transcript="${i}" title="Ask about this line">${escape(t.text)}</button></article>`).join('');
    transcriptKey = tk;
    if (nearBottom && currentView === 'transcript') $('content').scrollTop = $('content').scrollHeight;
  }
}
function renderAttachments(images) {
  const container=$('attachment');container.hidden=!images.length;
  const key=JSON.stringify(images);
  if(container.dataset.key===key)return;
  container.innerHTML=images.map((image,i)=>`<div class="attachment-chip"><img src="${escape(image.preview)}" alt="Attachment ${i+1}"><span>${escape(image.name)} ${i+1}</span><button data-remove-image="${escape(image.id)}" type="button" aria-label="Remove attachment ${i+1}">×</button></div>`).join('');
  container.dataset.key=key;
}
function messageImages(message) {return message?.images || (message?.image?[{preview:message.image}]:[]);}
function followLatestMessage() {
  pendingTurnAnchor = true;
  layoutLatestTurn();
  if(typeof requestAnimationFrame === 'function') requestAnimationFrame(layoutLatestTurn);
}
function layoutLatestTurn() {
  if(currentView !== 'chat' || state?.compact) { updateMessageScroll(); return; }
  const content = $('content'), messages = $('messages');
  const answer = messages.lastElementChild;
  const question = answer?.previousElementSibling?.classList.contains('user') ? answer.previousElementSibling : null;
  // A long question (often a voice transcript) keeps only its last lines in view so the answer starts on screen.
  const questionHeight = question?.offsetHeight || 0, peek = Math.min(questionHeight, Math.round(content.clientHeight / 4));
  if(answer?.classList.contains('assistant')) {
    // Reserve a viewport for the latest turn so even a short answer leaves its question at the top.
    answer.style.minHeight = `${Math.max(0, content.clientHeight - peek - 18)}px`;
  }
  if(pendingTurnAnchor && content.clientHeight > 0) {
    const anchor = question && questionHeight <= peek ? question : answer;
    const offset = anchor === answer ? peek : 0;
    if(anchor) content.scrollTop += anchor.getBoundingClientRect().top - content.getBoundingClientRect().top - 6 - offset;
    else content.scrollTop = 0;
    pendingTurnAnchor = false;
  }
  updateMessageScroll();
}
function updateMessageScroll() {
  const content = $('content');
  const visible = currentView === 'chat' && !state?.compact;
  const below = visible && content.scrollHeight - content.scrollTop - content.clientHeight > 4;
  $('jump-latest').hidden = !below;
  content.classList.toggle('more-below', !!below);
  updatePageIndicator();
}
const copyIcon = '<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/></svg>';
const copiedIcon = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"/></svg>';
function assistantMarkup(m, i, messages) {
  const request = messages[i - 1];
  const images=messageImages(request);
  const screen=request?.role==='user'?images.map((_,index)=>`<button class="viewed-screen" data-screen="${i-1}" data-image-index="${index}" aria-label="Preview image ${index+1}">${images.length===1?'Viewed screen':`Image ${index+1}`}</button>`).join(''):'';
  const working = m.state === 'working';
  const text = m.text ? markdown(m.text) : working ? '<span class="loading-dot" role="status" aria-label="Loading"></span>' : m.state === 'failed' || m.state === 'interrupted' ? '' : '<p>Nothing to add right now.</p>';
  const error = m.state === 'failed' || m.state === 'interrupted' ? `<div class="message-state">${escape(m.error || 'Answer stopped')}</div>` : '';
  const controls = !working ? `<div class="response-actions">${m.text?.trim() ? `<button class="response-copy" data-copy="${i}" title="Copy response" aria-label="Copy response">${copyIcon}</button>` : ''}${i === messages.length - 1 ? '<details class="response-more"><summary aria-label="Response actions" title="Response actions">···</summary><button data-retry="true">Retry answer</button></details>' : ''}${m.provider?`<span class="response-provider" title="${escape(m.model)}">${m.provider==='claude'?'Claude':'Codex'}</span>`:''}</div>` : '';
  return `${screen ? `<div class="viewed-screens">${screen}</div>` : ''}<div class="markdown">${text}</div>${error}${controls}`;
}
function renderMessages(s) {
  const key = JSON.stringify([s.session.id,s.session.messages,s.preferences?.showRequestDetails]);
  if (key !== messagesKey) {
    if(displayedSession !== s.session.id) { $('messages').replaceChildren(); displayedSession = s.session.id; latestTurnKey = ''; hideScreenPreview(); }
    $('welcome').hidden = s.session.messages.length > 0;
    const container = $('messages');
    s.session.messages.forEach((m, i) => {
      let article = container.children[i];
      if(!article) { article = document.createElement('article'); container.appendChild(article); }
      article.className = `message ${m.role}`;
      if(i !== s.session.messages.length - 1) article.style.minHeight = '';
      const signature = JSON.stringify([m,s.preferences?.showRequestDetails,i === s.session.messages.length - 1,s.session.messages[i-1]?.image]);
      if(article.dataset.signature === signature) return;
      if(m.role === 'user') {
        article.innerHTML = `<div class="text">${escape(m.text)}</div>${m.context && s.preferences?.showRequestDetails ? `<details class="request-context"><summary>${m.context.screen?'Viewed screen · ':''}${m.context.transcriptCount} transcript segments · ${escape(m.context.mode)}${m.context.smart?' · Smart':''}</summary><pre>${escape(m.prompt||'')}</pre></details>`:''}`;
      } else {
        // Keep the screenshot trigger and existing messages stable during streamed updates.
        const holder = document.createElement('div'); holder.innerHTML = assistantMarkup(m, i, s.session.messages);
        if(article.querySelector('.markdown')) {
          const previous = article.querySelector('.markdown'), next = holder.querySelector('.markdown');
          if(previous.innerHTML !== next.innerHTML) previous.innerHTML = next.innerHTML;
          for(const selector of ['.message-state','.response-actions']) {
            article.querySelector(selector)?.remove();
            const element = holder.querySelector(selector); if(element) article.appendChild(element);
          }
        } else article.innerHTML = holder.innerHTML;
      }
      article.dataset.signature = signature;
    });
    while(container.children.length > s.session.messages.length) container.lastElementChild.remove();
    markLatestTurn();
    const turn = `${s.session.id}:${s.session.messages.length}`;
    if(turn !== latestTurnKey) { latestTurnKey = turn; followLatestMessage(); }
    else layoutLatestTurn();
    messagesKey = key;
  }
}
$('compact-toggle').onclick = () => act('compact', !state.compact);
$('more-toggle').onclick=()=>act('more');
$('mode-toggle').onclick=()=>act('choose-mode');
$('view-back').onclick=()=>showView('chat');
$('answer-toggle').onclick = () => act('choose-answer');
$('privacy-toggle').onclick = () => act('toggle-privacy');
$('ask-form').onsubmit = event => {event.preventDefault();return submit('assist');};
$('question').onpointerdown=()=>{if(state?.preferences?.contentProtection && state?.preferences?.noFocusWhenPrivate)act('type-question');};
$('question').onkeydown = event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); $('ask-form').requestSubmit(); } };
for (const id of ['image', 'stop', 'dismiss-error']) $(id).onclick = () => act(id);
$('listen').onclick = () => act('listen');
$('messages').onclick = async event => {
  if(event.target.closest('[data-retry]')) {await act('retry');return;}
  const screen = event.target.closest('[data-screen]');
  if(screen) { showScreenPreview(screen); return; }
  const button = event.target.closest('[data-copy]');
  if (button) {
    await navigator.clipboard.writeText(state.session.messages[Number(button.dataset.copy)].text);
    button.innerHTML = copiedIcon; button.title = 'Copied'; button.setAttribute('aria-label','Response copied');
    setTimeout(()=>{if(button.isConnected){button.innerHTML=copyIcon;button.title='Copy response';button.setAttribute('aria-label','Copy response');}},2000);
  }
};
function hideScreenPreview() { $('screen-preview').hidden = true; }
function showScreenPreview(button) {
  const image = messageImages(state?.session.messages[Number(button.dataset.screen)])[Number(button.dataset.imageIndex)||0]?.preview;
  if(!image) return;
  const preview = $('screen-preview');
  preview.querySelector('img').src = image; preview.hidden = false;
  const position = () => {
    const bounds = button.getBoundingClientRect(), height = preview.offsetHeight;
    preview.style.left = `${Math.max(8,Math.min(bounds.left,window.innerWidth-preview.offsetWidth-8))}px`;
    preview.style.top = `${Math.max(8,Math.min(bounds.bottom+8,window.innerHeight-height-8))}px`;
  };
  preview.querySelector('img').onload = position; position();
}
$('messages').addEventListener('pointerover',event=>{const button=event.target.closest('[data-screen]');if(button)showScreenPreview(button);});
$('messages').addEventListener('pointerout',event=>{if(event.target.closest('[data-screen]')&&!event.relatedTarget?.closest?.('[data-screen]'))hideScreenPreview();});
$('messages').addEventListener('focusin',event=>{const button=event.target.closest('[data-screen]');if(button)showScreenPreview(button);});
$('messages').addEventListener('focusout',hideScreenPreview);
document.addEventListener('keydown',event=>{if(event.key==='Escape')hideScreenPreview();});
$('content').addEventListener('scroll',()=>{hideScreenPreview();updateMessageScroll();});
$('jump-latest').onclick = () => { pendingTurnAnchor=false;$('content').scrollTo({top:$('content').scrollHeight,behavior:'smooth'}); };
for (const button of document.querySelectorAll('[data-prompt]')) button.onclick = () => { $('question').value = button.dataset.prompt; saveDraft();$('question').focus(); if (button.dataset.prompt.includes('screen')) act('screen'); };
async function submit(kind='assist',extra={}) {
  if(state?.busy || state?.requesting) return;
  const text=['assist','screen','screen-transcript'].includes(kind)?$('question').value.trim():'';
  showView('chat');
  const result=await act('ask',{kind,text,...extra});
  if(result.ok && ['assist','screen','screen-transcript'].includes(kind) && $('question').value.trim()===text) { $('question').value='';saveDraft(); }
}
for(const button of document.querySelectorAll('[data-action]')) button.onclick=()=>submit(button.dataset.action);
$('screen').onclick=()=>act('screen');
$('attachment').onclick=event=>{const button=event.target.closest('[data-remove-image]');if(button)act('remove-image',button.dataset.removeImage);};
$('end-session').onclick=()=>act('end-session');
$('copy-transcript').onclick=()=>navigator.clipboard.writeText(state.session.transcript.map(t=>`${t.source}: ${t.text}`).join('\n'));
$('transcript-lines').onclick=event=>{const line=event.target.closest('[data-transcript]');if(line)submit('latest',{text:'Answer or explain the selected transcript entry.',transcriptIndex:Number(line.dataset.transcript)});};
function formatDuration(ms){const seconds=Math.max(0,Math.floor(ms/1000));return `${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`;}
function renderNotes(s){$('notes-content').innerHTML=s.session.notes?markdown(s.session.notes):'<p class="hint">Generate notes from your transcript, or end the session to create them automatically.</p>';}
$('copy-notes').onclick=()=>navigator.clipboard.writeText(state.session.notes||'');
$('edit-notes').onclick=()=>{$('notes-editor').hidden=false;$('notes-text').value=state.session.notes||'';};
$('save-notes').onclick=async()=>{await act('save-notes',$('notes-text').value);$('notes-editor').hidden=true;};
window.companion.onCommand?.(command=>{if(command==='focus-question'){$('question').focus();return;}if(command==='screen'){act('screen');return;}if(['assist','latest','screen-transcript'].includes(command))submit(command);});
window.companion.onNavigate?.(async view=>{if(view!=='new')await act('compact',false);showView(view==='new'?'chat':view);});
window.companion.onScroll?.(direction=>page(Math.sign(direction)||1));
window.companion.onPartial?.(partial=>{livePartials[partial.source]=partial.text?{text:partial.text,at:partial.at,tail:!!partial.tail}:null;if(state)renderLive(state);});
window.companion.onState(render);
if(typeof ResizeObserver === 'function') {
  const answerResize = new ResizeObserver(layoutLatestTurn);
  answerResize.observe($('messages')); answerResize.observe($('content'));
}
$('messages').addEventListener('load',layoutLatestTurn,true);
const lastHeard = { Me: 0, Computer: 0 };
// macOS names Alt "Option"; Windows writes Ctrl+Alt+L.
function keyLabel(accelerator,platform) {
  return platform==='darwin' || !platform ? accelerator.replaceAll('Alt','Option').replaceAll('+','–') : accelerator.replaceAll('Control','Ctrl').replace('Return','Enter');
}
function updateCaptureStatus() {
  if (!state) return;
  const heard = Object.entries(lastHeard).filter(([, at]) => Date.now() - at < 1800).map(([source]) => source === 'Me' ? 'microphone' : 'computer audio');
  $('capture-status').textContent = state.audioBusy ? state.audioStatus : state.pendingAudio ? `Transcribing ${state.pendingAudio} audio segment${state.pendingAudio === 1 ? '' : 's'}…` : state.listening ? (heard.length ? `Hearing ${heard.join(' + ')}…` : 'Listening · waiting for speech…') : state.session?.transcript.length ? `Listening stopped · ${state.session.transcript.length} segments` : 'Start listening to see your live transcript.';
  $('listen').title=state.listening?'Listening · '+formatDuration((state.session.listenedMs||0)+Date.now()-(state.captureStartedAt||Date.now()))+' · click to pause':'Listen'+(state.preferences?.shortcuts?.listen?' · '+keyLabel(state.preferences.shortcuts.listen,state.platform):'');
}
window.companion.onLevel(value => { $(value.source === 'Me' ? 'me-meter' : 'pc-meter').value = value.value; if (value.value > .032) lastHeard[value.source] = Date.now(); updateCaptureStatus(); });
window.companion.snapshot().then(s => { if (s.session) render(s); });

// Glance reading: text size, background opacity and focus on the latest answer.
function renderReading(p = {}) {
  const size = ['small', 'medium', 'large'].includes(p.textSize) ? p.textSize : 'medium';
  for (const option of ['small', 'medium', 'large']) document.body.classList.toggle('text-' + option, option === size);
  const alpha = Number.isFinite(p.panelOpacity) ? Math.min(1, Math.max(.5, p.panelOpacity)) : .68;
  document.body.style.setProperty?.('--panel-alpha', String(alpha));
  document.body.classList.toggle('focus', !!p.focusView);
}
// One chip for who answers: provider, model and speed.
function renderAnswerChip(s) {
  const provider = s.selectedProvider === 'claude' ? 'Claude' : 'Codex';
  const model = s.models?.find(m => m.model === s.selectedModel);
  const name = model?.displayName || s.selectedModel || '';
  const tier = model?.serviceTiers?.find(t => t.id === s.selectedServiceTier)?.name;
  const label = s.connecting ? `${provider} · connecting…` : !s.connected ? `${provider} · offline` : name ? `${provider} · ${name}` : provider;
  const detail = [s.connected && name, s.connected && s.selectedEffort, tier && tier !== 'Standard' && tier].filter(Boolean).join(' · ');
  $('answer-label').textContent = label;
  const title = `Answers from ${provider}${detail ? ' · ' + detail : ''} · Choose provider, model and speed`;
  $('answer-toggle').title = title; $('answer-toggle').setAttribute('aria-label', title);
  $('answer-toggle').disabled = !!(s.busy || s.requesting);
}
// One light for the answer: ready, thinking, answering or needs attention.
function answerState(s) {
  const provider = s.selectedProvider === 'claude' ? 'Claude' : 'Codex';
  const latest = s.session?.messages?.at(-1);
  if (s.problem) return ['problem', s.problem];
  if (s.connecting) return ['connecting', `Connecting to ${provider}…`];
  if (!s.connected) return ['problem', s.status || `${provider} disconnected`];
  if (s.transcribing) return ['thinking', 'Transcribing screenshots…'];
  if (s.busy && latest?.role === 'assistant' && latest.text) return ['answering', 'Answering…'];
  if (s.busy || s.requesting) return ['thinking', 'Thinking…'];
  return ['ready', s.status || `${provider} connected`];
}
function renderStatusLight(s) {
  const [kind, label] = answerState(s), light = $('status-light');
  light.className = kind; light.title = label; light.setAttribute('aria-label', label);
}
// A brief edge glow when the first words of an answer arrive.
let waitingAnswer = '', glowTimer;
function maybeGlow(s) {
  const messages = s.session?.messages || [], latest = messages.at(-1);
  const key = `${s.session?.id}:${messages.length}`;
  if (latest?.role !== 'assistant') return;
  if (!latest.text && latest.state === 'working') { waitingAnswer = key; return; }
  if (latest.text && waitingAnswer === key) {
    waitingAnswer = '';
    document.body.classList.remove('answer-arrived'); void document.body.offsetWidth;
    document.body.classList.add('answer-arrived');
    clearTimeout(glowTimer); glowTimer = setTimeout(() => document.body.classList.remove('answer-arrived'), 1400);
  }
}
// The latest question and answer are marked so focus view can caption the question and the panel can anchor the turn.
function markLatestTurn() {
  const container = $('messages'), last = container.lastElementChild;
  for (const element of container.children) element.classList.remove('latest-turn');
  if (!last) return;
  last.classList.add('latest-turn');
  if (last.classList.contains('assistant') && last.previousElementSibling?.classList.contains('user')) last.previousElementSibling.classList.add('latest-turn');
}
// Paging: each step keeps a little overlap so the reader never loses their place.
const PAGE_OVERLAP = 72;
const pageStep = () => Math.max(120, $('content').clientHeight - PAGE_OVERLAP);
// Paging forward never splits a code block that starts on the current page: the next page
// starts at the code (with its heading) so the whole block reads from the top.
function codeBlocks() {
  return [...$('messages').querySelectorAll('pre')].filter(pre => pre.getBoundingClientRect().height > 0);
}
function pageTarget(direction) {
  const content = $('content'), top = content.scrollTop, view = content.clientHeight;
  let target = top + direction * pageStep();
  if (direction > 0) {
    const origin = content.getBoundingClientRect().top;
    for (const pre of codeBlocks()) {
      const heading = /^H[1-6]$/.test(pre.previousElementSibling?.tagName || '') ? pre.previousElementSibling : null;
      const start = top + (heading || pre).getBoundingClientRect().top - origin;
      const end = top + pre.getBoundingClientRect().bottom - origin;
      if (start > top + view * .25 && start < target && end > top + view) { target = start - 8; break; }
    }
  }
  return Math.max(0, Math.min(target, content.scrollHeight - view));
}
function page(direction) { $('content').scrollTo({ top: pageTarget(direction), behavior: 'smooth' }); }
function latestTurnStart() {
  const first = $('messages').querySelector('.latest-turn');
  if (!first) return null;
  const content = $('content');
  return content.scrollTop + first.getBoundingClientRect().top - content.getBoundingClientRect().top - 6;
}
function updatePageIndicator() {
  const indicator = $('page-indicator'), content = $('content');
  const start = currentView === 'chat' && !state?.compact ? latestTurnStart() : null;
  if (start === null || !Number.isFinite(start)) { indicator.hidden = true; return; }
  const step = pageStep(), rest = content.scrollHeight - Math.max(0, start) - content.clientHeight;
  const total = 1 + Math.max(0, Math.ceil((rest - 4) / step));
  if (!(total > 1) || content.scrollTop < start - 4) { indicator.hidden = true; return; }
  const current = Math.min(total, 1 + Math.max(0, Math.round((content.scrollTop - Math.max(0, start)) / step)));
  indicator.textContent = `${current}/${total}`; indicator.hidden = false;
}
// Answer room: while an answer is on screen the input bar and toolbar tuck away, giving the
// answer the whole panel. They slide back over it while the pointer is on the panel, and stay
// while a question is being written or screenshots are queued.
let pointerIn = false, tuckTimer = null;
function composing() {
  const question = $('question');
  return document.activeElement === question || !!question?.value?.trim() || !$('attachment').hidden;
}
function renderTuck() {
  const s = state || {};
  const allowed = s.preferences?.tuckControls !== false && !s.compact && currentView === 'chat' && (s.session?.messages?.length || 0) > 0;
  const tucked = allowed && !composing();
  document.body.classList.toggle('tucked', tucked);
  document.body.classList.toggle('controls-in', tucked && pointerIn);
}
function pointerArrived() { clearTimeout(tuckTimer); tuckTimer = null; if (!pointerIn) { pointerIn = true; renderTuck(); } }
// The page gets no pointer events over drag areas, so leaving is confirmed with the main process.
async function confirmPointerLeft() {
  tuckTimer = null;
  const reply = await act('pointer-inside').catch(() => null);
  if (tuckTimer) return;
  if (reply?.value === true || reply === true) { tuckTimer = setTimeout(confirmPointerLeft, 600); return; }
  pointerIn = false; renderTuck();
}
document.addEventListener('mouseover', pointerArrived);
document.documentElement.addEventListener?.('mouseleave', () => { clearTimeout(tuckTimer); tuckTimer = setTimeout(confirmPointerLeft, 450); });
for (const type of ['focusin', 'focusout', 'input']) document.addEventListener(type, () => renderTuck());
// Live words: the last few words heard, newest at the right edge. Words already sent are dimmed.
let livePartials = {};
function liveWords(s) {
  const session = s.session || {}, sent = new Set(session.sentTranscriptKeys || []);
  const items = (session.transcript || []).slice(-6).map(t => ({ source: t.source, text: t.text, at: t.at, sent: sent.has(t.id || JSON.stringify([t.at, t.source, t.text])) }));
  let recent = items;
  for (const [source, partial] of Object.entries(livePartials)) {
    if (!partial?.text) continue;
    // A long utterance is previewed from its last few seconds only, so older lines would leave a gap before it.
    if (partial.tail) recent = recent.filter(item => item.partial || item.at >= partial.at);
    recent.push({ source, text: partial.text, at: partial.at, partial: true });
  }
  const ordered = recent.sort((a, b) => a.at - b.at);
  return ordered.flatMap(item => String(item.text).split(/\s+/).filter(Boolean).map(word => ({ ...item, word }))).slice(-40);
}
function renderLive(s) {
  const show = !!(s.listening || s.audioBusy || s.pendingAudio);
  $('live').hidden = !show; document.body.classList.toggle('live-on', show);
  if (!s.listening && !s.pendingAudio) livePartials = {};
  if (!show) return;
  const warning = /failed|stopped/i.test(s.audioStatus || '');
  $('live-dot').classList.toggle('starting', !!s.audioBusy); $('live-dot').classList.toggle('warn', warning);
  $('live').title = s.audioStatus || '';
  const words = liveWords(s);
  $('live-words').innerHTML = words.length
    ? words.map(w => `<span class="w ${w.source === 'Me' ? 'me' : 'them'}${w.sent ? ' sent' : ''}${w.partial ? ' partial' : ''}">${escape(w.word)}</span>`).join('') + (s.pendingAudio ? '<span class="live-pending" aria-hidden="true">…</span>' : '')
    : `<span class="live-hint">${escape(s.audioBusy ? s.audioStatus : warning ? s.audioStatus : s.pendingAudio ? 'Transcribing…' : 'Listening…')}</span>`;
}
// Resize the expanded panel from its bottom-right corner; the size is remembered.
let resizing = null;
const nextFrame = fn => typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : setTimeout(fn, 16);
$('resize-handle').onpointerdown = event => {
  if (state?.compact) return;
  event.preventDefault(); $('resize-handle').setPointerCapture?.(event.pointerId);
  resizing = { x: event.screenX, y: event.screenY, width: window.innerWidth, height: window.innerHeight, frame: 0, next: null };
};
$('resize-handle').onpointermove = event => {
  if (!resizing) return;
  resizing.next = { width: Math.round(resizing.width + event.screenX - resizing.x), height: Math.round(resizing.height + event.screenY - resizing.y) };
  if (!resizing.frame) resizing.frame = nextFrame(() => { if (!resizing) return; resizing.frame = 0; act('resize-panel', resizing.next); });
};
const endResize = () => { if (!resizing) return; const next = resizing.next; resizing = null; if (next) act('resize-panel', { ...next, done: true }); };
$('resize-handle').onpointerup = endResize; $('resize-handle').onpointercancel = endResize;
