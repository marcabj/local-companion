const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Child processes are started without a shell, so on Windows the npm .cmd shims
// cannot be launched directly; resolve the real executable instead.
function onPath(name, env = process.env) {
  const extensions = process.platform === 'win32' ? ['.exe', '.com'] : [''];
  for (const directory of String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean))
    for (const extension of extensions) {
      const candidate = path.join(directory, name + extension);
      if (fs.existsSync(candidate)) return candidate;
    }
  return null;
}

function windowsCodex() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming');
  const triple = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  const platformPackage = process.arch === 'arm64' ? 'codex-win32-arm64' : 'codex-win32-x64';
  const npm = path.join(appData, 'npm/node_modules/@openai/codex');
  return [
    path.join(npm, 'node_modules/@openai', platformPackage, 'vendor', triple, 'bin/codex.exe'),
    path.join(npm, 'node_modules/@openai', platformPackage, 'vendor', triple, 'codex/codex.exe'),
    path.join(npm, 'vendor', triple, 'bin/codex.exe'),
    path.join(npm, 'vendor', triple, 'codex/codex.exe'),
    path.join(os.homedir(), '.local/bin/codex.exe'),
  ];
}

function windowsClaude() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming');
  return [
    path.join(os.homedir(), '.local/bin/claude.exe'),
    path.join(appData, 'npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe'),
  ];
}

function findCli(name, override, unixCandidates) {
  const windows = process.platform === 'win32';
  const candidates = [override, ...(windows ? (name === 'codex' ? windowsCodex() : windowsClaude()) : unixCandidates)].filter(Boolean);
  return candidates.find(p => fs.existsSync(p)) || (windows && onPath(name)) || name;
}

module.exports = { findCli, onPath };
