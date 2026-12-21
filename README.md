# Local Companion

A floating macOS and Windows assistant for screenshots, live audio transcripts and quick answers. Responses run through your signed-in Codex CLI or Claude Code CLI; NVIDIA Parakeet transcribes microphone and computer audio locally on Apple Silicon, or optionally Codex dictation online (the only option on [Windows](#windows)).

This is a source release of a local prototype. It is inspired by Cluely's interaction design and is independent of Cluely. It includes original mode instructions and no extracted Cluely binaries or assets.

## What it does

- **Continuous chat:** typed messages, screenshots and speech share one conversation until New chat. Mode instructions configure it separately from your messages.
- **Screen → queue → Send:** collect multiple screenshots or attach PNG/JPEG files, remove any individually, then send with optional text. Capture alone does not request an answer.
- **Listen → Send:** transcribe continuously and submit new speech on demand. Listening continues while an answer generates.
- **Quick Assist:** explicitly capture and send a fresh screenshot with queued images, new speech and your message.
- **Floating chat:** translucent, resizable panel, streamed Markdown and code, questions anchored near the top, screenshot previews and a jump-to-bottom button.
- **Glance reading:** a live words strip while listening, a status light, adjustable text size and background, focus on the latest answer and page-by-page scrolling, for reading while you do something else.
- **Answer provider:** switch between Codex and Claude Code from the toolbar's answer chip or the Dashboard. Each provider keeps its own model settings and session; switching carries the chat's earlier messages and images to the newly selected provider. Requests never fall back silently to the other provider.
- **Model and mode pickers:** the answer chip also chooses the provider's model, reasoning effort and advertised answer-speed tier; Mode picks interview, coding, online-assessment, behavioral and other modes, or Plain to send only what you type, say or show.
- **Dashboard:** a separate window for setup: choose which saved context documents apply to the current chat, edit modes and reference files, browse history and change settings. It and the floating panel are never shown together.
- **Transcribe screenshots:** optionally have the provider transcribe queued screenshots verbatim in a hidden request and send that text in their place.
- **Local history:** save conversations, transcripts and notes; import text, PDF and DOCX context.
- **Privacy mode:** requests window capture exclusion and hides the Dock/Mission Control entry. Protection depends on macOS and the capture application; it is not a universal invisibility guarantee.

## Requirements

- Apple Silicon Mac with macOS 15 or newer.
- Node.js 22.12 or newer, npm and Python 3.12.
- Xcode Command Line Tools (`xcode-select --install`).
- At least one answer provider:
  - [Codex CLI](https://developers.openai.com/codex/cli), installed and signed in with `codex login`; or
  - [Claude Code](https://code.claude.com/docs/en/quickstart), installed and signed in with `claude auth login`.
- Internet access for answers and the first Parakeet model download.

## Build and run

```sh
git clone https://github.com/marcabj/local-companion.git
cd local-companion
npm ci
python3.12 -m venv .venv
.venv/bin/python -m pip install -r requirements.lock
node scripts/signing.cjs --setup
npm test
npm run test:native
npm run build
open "$HOME/Applications/Local Companion.app"
```

The build compiles the Swift capture helper, packages the arm64 Electron app and installs it in `~/Applications/Local Companion.app`. Quit an existing Local Companion before rebuilding. The app uses the checkout's `.venv` and transcription scripts, so keep the checkout in place after building. `npm start` runs the development Electron app after the helper has been built; macOS can treat that as a different application for permissions.

The first Listen can take longer while Parakeet downloads `mlx-community/parakeet-tdt-0.6b-v3` into your Hugging Face cache. The model stays warm during short pauses. After 45 paused minutes with all transcription finished, its worker exits to release memory. Listen automatically reloads it from cache.

### Permissions and signing

Allow microphone access when requested. Enable Local Companion in **System Settings → Privacy & Security → Screen & System Audio Recording** for screenshots and computer audio. Follow any macOS request to reopen the app. Listen uses Core Audio process taps for computer playback, with a separate AVFoundation microphone session; it does not start a screen-video stream. macOS recording indicators can still appear.

The one-time signing setup creates a personal certificate in a dedicated local keychain. Preserve `~/Library/Application Support/Local Companion Signing/` between builds: changing that identity can require renewing permissions. The build fails if that identity is missing rather than silently replacing it. Keys and generated signing state are not part of this repository. This personal build is not notarized for general binary distribution.

## Controls

| Action | Default shortcut |
| --- | --- |
| Send message, queued images and new speech | Control–Option–Enter |
| Queue a screenshot | Control–Option–' |
| Quick Assist: capture screen and send | Control–Option–`\` |
| Listen / Pause | Control–Option–L |
| New chat | Control–Option–N |
| Transcribe screenshots on / off | Control–Option–T |
| Show / hide panel | Control–Option–Space |
| Focus question input | Control–Option–P |
| Move panel (hold to keep moving) | Command–Arrow |
| Previous / next page of the answer | Control–Option–Shift–Up / Down |

Screen shortcuts use physical key positions. On Canadian–CSA, the screen-only and combined keys are **è** and **à**. Shortcuts are editable in **Dashboard → Settings → Keyboard shortcuts** and may conflict with other applications.

- Start **Listen** once. Enter sends your message, queued images and new speech. Control–Option–Enter does the same as Send, including image-only messages, even when another app is focused.
- **Dashboard → Settings → Audio → Speech to text** chooses **Local Parakeet** (default) or **Codex dictation (online, experimental)**. Codex dictation uploads each speech segment to ChatGPT's undocumented `backend-api/transcribe` endpoint using your Codex CLI sign-in, whichever answer provider you use. It can stop working at any time. If the sign-in check or a request fails, the rest of that Listen session uses Parakeet and the status line says why; the next Listen tries Codex again.
- Click **Screen** to queue a screenshot without submitting. Capture several views, add any text, then Send. The paperclip accepts multiple image files. Capturing temporarily hides the panel.
- Choose **… → Quick Assist · screen + voice** or the combined shortcut to capture and send immediately. Automatic screen capture for typed messages is optional and initially off.
- Click the square **Stop** button in the composer to interrupt thinking or generation. Click **Pause** to stop audio capture separately.
- Click the **answer chip** (for example **Codex · GPT-6.1 Sol**) to choose the answer provider at the top of its menu. Wait for an active answer to finish before switching. Each completed answer shows which provider wrote it.
- The same **answer chip** menu lists the model, reasoning effort and answer speed. Faster service tiers can consume more of your Codex allowance; the menu uses descriptions advertised by the provider. Claude offers the Fable, Opus, Sonnet and Haiku aliases with low to max effort; the label shows the version the CLI reports. Fast mode is Opus-only and billed as extra usage on subscriptions; when Claude declines it, the app says so and the answer uses standard speed. Your account determines which models can answer.
- Open **Mode** to select a mode or toggle **Transcribe screenshots**. Edit instructions, background and reference files in **Dashboard → Modes**, and tick the context documents for the current chat on **Dashboard → Start**.
- Hover or focus each image label for its preview. Copy appears after the response finishes; Retry is in the small response menu.
- **…** contains Quick Assist, Transcript, Notes, **Reading** (text size, background, focus on latest answer), New chat and Dashboard. The menu-bar icon also opens the Dashboard. The eye/incognito button toggles Privacy mode while leaving the panel visible.

New chat / Command–N leaves an already fresh chat in place, preserving its draft and queued images.

### Glance reading

- **Live words strip:** while Listen runs, one line above the toolbar shows the last few words heard, newest at the right edge; older words fade out on the left. Computer audio is white, your microphone blue, and words already sent are dimmed. It also shows in the compact widget.
- **Words as they’re spoken** (**Dashboard → Settings → Audio**, on by default, local Parakeet only): the capture helper writes the last 4 s of an unfinished utterance every 0.75 s; only the newest preview per source is transcribed, and only while no finished segment is waiting. Previews are display-only: the finished segment replaces them and is what gets sent. On a 41-second speech recording this added about 8 s of Parakeet work (roughly 20% busy while someone talks) and about twice the CPU, with no extra memory. Applies the next time you start Listen.
- **Status light** beside **…**: green ready, pulsing blue thinking, blue answering, amber connecting or needs attention (hover for details). The panel edge glows briefly when the first words of an answer arrive.
- **Reading settings** (**… → Reading**, or **Dashboard → Settings → Reading**): text size Small/Medium/Large (13/15/20 px, default Medium), background opacity 50–100% (default 68%), and **Focus on latest answer** (default on), which shows the newest question as a one-line caption above its answer and starts each new answer at the top; earlier messages stay above it. Prose lines are capped at about 66 characters. Reading settings can change while an answer streams.
- **Paging:** the scroll shortcuts move one screen at a time with a small overlap, and a page counter (for example 2/3) appears when the latest answer runs past one screen. Paging forward starts a page at a code block and its heading instead of splitting the block.
- **Hide controls while reading** (on by default): while an answer is on screen, the message bar and toolbar tuck away so the answer fills the panel. Point at the panel to slide them back; they stay while you type a question or have screenshots queued.
- **Code** keeps its 14.5 px size at Small and Medium text (16 px at Large).
- **Resizable panel:** drag the bottom-right corner (or an edge) of the expanded panel; width 600–1400 points. The size is remembered and the compact widget keeps the same width.

## Windows

The same app runs on Windows 10 (version 2004 or later) and Windows 11, with these differences:

- **Speech to text is Codex dictation only.** Parakeet runs through MLX, which needs Apple Silicon, so Windows sends each speech segment to Codex dictation with your Codex sign-in (`codex login` once). A failed request loses only that speech; listening continues. Show words as they’re spoken (a Parakeet feature) is hidden.
- **Audio capture** is `native/windows/Capture.cs`, the counterpart of `Capture.swift`, using the same JSON-lines protocol. The microphone uses WASAPI shared-mode capture. Computer audio uses WASAPI process loopback: one chosen application, or everything except the companion's own processes. If process loopback is unavailable, it falls back to the default output device.
- **Shortcuts:** move the panel with Control+Arrow (held to keep moving) and show/hide it with Control+Alt+Space (Control+Alt+H when another app already holds Space). The other shortcuts match macOS. If another app already holds a shortcut, the rest still register and the companion names the one to change.
- **No taskbar button:** the floating panel never appears on the taskbar; open it with its shortcut or the notification-area icon. The Dashboard shows a taskbar button only while it is open.
- **Privacy mode** asks Windows to exclude the panel from capture (`WDA_EXCLUDEFROMCAPTURE`). There is no Dock or screen-recording permission. The microphone follows Settings → Privacy & security → Microphone.
- **CLIs:** Codex is found in its npm install (`%APPDATA%\npm`) or on `PATH`; Claude Code in `%USERPROFILE%\.local\bin` or on `PATH`. `COMPANION_CODEX` and `COMPANION_CLAUDE` override both.

Requirements: Node.js 22.12 or later and the .NET Framework 4.8 C# compiler that ships with Windows. Context files (PDF/Word) are read with Python; for PDFs, install `pypdf` into `.venv` (`py -m venv .venv` then `.venv\Scripts\pip install pypdf`) or into the Python on `PATH`.

```powershell
npm install
node scripts/build-windows.cjs --helper   # compile .build\CompanionCapture.exe
npm start                                 # run from source
npm run build                             # install to %LOCALAPPDATA%\Programs\Local Companion with a Start Menu shortcut
```

`node scripts/build-windows.cjs --no-install` packages into `.build\package` without installing. Windows builds are unsigned.

## Data and account usage

Parakeet transcription runs on your Mac. With Codex dictation selected, every microphone and computer-audio segment is uploaded to OpenAI, including room speech the microphone picks up. Asking for an answer sends the composed question and applicable transcript, screenshots, mode instructions and reference text to the selected answer provider. Switching providers sends earlier messages and images that provider has not yet seen with the next request. Mode instructions and references configure the conversation initially and when changed; ordinary messages do not repeat them. Smart research optionally enables web search. Model inference is not local. With ChatGPT sign-in, answers use the account's allowance; an API-key configuration follows its provider's billing.

The app starts its own `codex app-server --listen stdio://` process and uses existing Codex authentication. The Codex desktop app does not need to be open. `COMPANION_CODEX` can point to a specific CLI executable. The companion disables configured development MCP servers for its own threads and enables web search only when Smart research is on. Codex memories, skills, hooks, apps and project documents are also turned off for these threads, so interview chats stay small and never feed Codex memory.

For Claude, choose **Dashboard → Settings → Answer provider → Claude**, click **Sign in to Claude…**, finish the login in Terminal, then click **Reconnect Claude**. The app runs `claude -p` with streaming JSON input and output and resumes its own Claude session on follow-up turns. It uses your normal Claude Code authentication; an API key set in the environment takes precedence and uses API billing, which the connection status shows. `COMPANION_CLAUDE` can point to a specific executable. Mode instructions go in the system prompt. Normal answers run without tools; Smart research enables only WebSearch and WebFetch. Configured MCP servers and settings are excluded. Claude Code limits piped input to 10 MB, so an oversized request reports an error and keeps unsent inputs. Check Anthropic's terms before using subscription login with third-party tools.

Application data lives in `~/Library/Application Support/Local Companion/`:

- `history.json`: messages, transcripts, notes, settings, mode/reference text, image previews and separate Codex/Claude session IDs.
- `images/`: attached image files.
- `audio-temp/`: temporary WAV segments and live previews, normally removed after transcription.
- `workspace/`: working directory for the companion's Codex and Claude processes.

Each CLI also retains its normal local conversation state. There is no automatic history retention limit; an abrupt exit can leave temporary audio files. The repository ignores runtime state, recordings, screenshots, credentials, virtual environments and build outputs.

## Development and tests

```sh
npm test                # Offline JS tests; macOS signing test uses the setup identity
npm run test:native     # Swift PCM/capture-buffer tests; macOS only
```

The tests cover chat continuity, multiple-image queues, incremental speech, worker idle unloading and reloading, transcript flushing, cancellation transport, renderer behavior, glance reading (live words strip, status light, focus view, paging and resizing), live-preview queueing, audio readiness, Claude streaming/sign-in/cancellation handling, Claude model, effort and Fast-mode reporting, Transcribe mode, the Dashboard, provider routing and persistent signing identity. They do not call models; Claude tests use a local fixture in place of the CLI. CI runs the portable tests on Linux, where the macOS signing test is skipped.

Live checks are separate and consume account usage:

```sh
node tests/provider-smoke.cjs claude # or codex; expects .build/test-screen.png containing 42
node tests/chat-flow-smoke.cjs # expects .build/test-screen.png containing 42
node tests/screen-context-smoke.cjs /absolute/path/to/invert-binary-tree.png
node tests/live-capture-check.cjs 'expected speech' Computer
```

`tests/codex-smoke.cjs` also checks real image input, continuation and cancellation; it expects a test image at `.build/test-screen.png` containing the number 42. `tests/provider-smoke.cjs` checks a cross-provider history handoff, image input, continuation and Stop against the named provider. Live checks and their generated evidence are not included in `npm test`.

`node tests/audio-idle-smoke.cjs /absolute/path/to/speech.wav` verifies real local Parakeet unload/reload using a shortened test timeout and a known mono 16 kHz WAV, without Codex calls.

The source is organized as follows:

- `src/main.cjs`: Electron lifecycle, shortcuts, capture and request routing.
- `src/providers.cjs`: provider selection, event routing and cross-provider history handoff.
- `src/codex.cjs`: Codex app-server transport and interruption.
- `src/claude.cjs`: Claude Code CLI streaming transport, session resume and interruption.
- `src/audio.cjs` and `scripts/transcribe.py`: audio segmentation and local ASR worker.
- `native/Capture.swift`: microphone capture, Core Audio taps and PCM conversion.
- `src/prompts.cjs` and `src/interview-mode-prompts.json`: request context and editable modes.
- `src/renderer.js`, `src/index.html`, `src/styles.css`: floating interface.
- `src/dashboard.html`, `src/dashboard.js`, `src/dashboard.css`: Dashboard window for context, modes, history and settings.
- `scripts/build.cjs`, `scripts/signing.cjs`: personal local build and stable signing.

## Limits

Transcription is emitted in utterance segments; the optional word-by-word preview is display-only and is replaced by each finished segment. Audio channels are labeled Me/Computer, not verified speaker identities; speaker playback may be picked up by both. Headphones reduce duplicate pickup. Echo cancellation, diarization and automatic answering are not implemented.

Live answers use up to 24,000 new transcript characters; recaps and notes use up to 160,000. Reference files are limited to 20 MB input, 100,000 extracted characters per file and 200,000 per mode. Scanned PDFs need OCR. Full conversation histories, model context limits and provider behavior can affect answers.

This prototype has no cloud sync, calendar integration, account/billing system, automatic updater or notarized installer. Privacy mode uses standard Electron/macOS window controls and cannot hide the process from system tools. See [Electron's capture-exclusion limitations](https://www.electronjs.org/docs/latest/api/browser-window#winsetcontentprotectionenable-macos-windows).

## Acknowledgements and license

[REA](https://github.com/morluto/rea) helped inspect interaction patterns during development. It is not embedded in the app. The public runtime uses independently written application code and mode instructions. Transcription uses [Parakeet MLX](https://github.com/senstella/parakeet-mlx) and the [Parakeet model](https://huggingface.co/mlx-community/parakeet-tdt-0.6b-v3); their own terms apply. Electron, Geist, marked and DOMPurify are installed as dependencies with their respective licenses.

Local Companion source is licensed under [ISC](LICENSE).

Local input diagnostics are kept in `~/Library/Application Support/Local Companion/diagnostics/input.jsonl` and `input.previous.jsonl`, capped at 1 MiB each. They record window focus/enabled state, operation flags, renderer health replies, and native/DOM input counts every five seconds. They do not record key values, message text, screenshots, or audio. If interaction stops, keep the app open so the failed state can be inspected before restarting.
