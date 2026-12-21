// Windows build: compiles the capture helper with the C# compiler that ships with the
// .NET Framework, packages the Electron app and installs it for the current user.
//   node scripts/build-windows.cjs           build and install
//   node scripts/build-windows.cjs --helper  only compile .build/CompanionCapture.exe (for npm start)
//   node scripts/build-windows.cjs --no-install  package into .build/package without installing
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const project = path.resolve(__dirname, '..');

function compiler() {
  const windows = process.env.WINDIR || 'C:\\Windows';
  const found = ['Framework64', 'Framework'].map(f => path.join(windows, 'Microsoft.NET', f, 'v4.0.30319', 'csc.exe')).find(p => fs.existsSync(p));
  if (!found) throw new Error('The .NET Framework 4 C# compiler (csc.exe) was not found. Enable .NET Framework 4.8 in Windows Features.');
  return found;
}

function compileHelper() {
  fs.mkdirSync(path.join(project, '.build'), { recursive: true });
  const output = path.join(project, '.build', 'CompanionCapture.exe');
  execFileSync(compiler(), ['-nologo', '-optimize+', '-platform:anycpu', `-out:${output}`, path.join(project, 'native', 'windows', 'Capture.cs')], { stdio: 'inherit', cwd: project });
  return output;
}

function shortcut(target, link) {
  const quote = value => `'${value.replaceAll("'", "''")}'`;
  const script = `$s=(New-Object -ComObject WScript.Shell).CreateShortcut(${quote(link)});$s.TargetPath=${quote(target)};$s.WorkingDirectory=${quote(path.dirname(target))};$s.Description='Local Companion';$s.Save()`;
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: 'inherit' });
}

async function main() {
  process.chdir(project);
  const helper = compileHelper();
  if (process.argv.includes('--helper')) { console.log(`Built ${helper}`); return; }
  const { packager } = require('@electron/packager');
  fs.writeFileSync('runtime.json', JSON.stringify({ project }));
  const [packaged] = await packager({ dir: project, name: 'Local Companion', executableName: 'Local Companion', platform: 'win32', arch: process.arch, out: '.build/package', overwrite: true, asar: false, prune: true,
    ignore: [/^\/\.analysis/, /^\/\.build/, /^\/\.venv/, /^\/\.git/, /^\/tests/, /^\/native/],
    extraResource: [helper],
    win32metadata: { CompanyName: 'Local Companion', FileDescription: 'Local Companion', ProductName: 'Local Companion', InternalName: 'Local Companion' },
  });
  if (process.argv.includes('--no-install')) { console.log(`Packaged ${path.join(packaged, 'Local Companion.exe')}`); return; }
  const destination = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData/Local'), 'Programs', 'Local Companion');
  if (fs.existsSync(destination)) fs.rmSync(destination, { recursive: true, maxRetries: 5, retryDelay: 200 });
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(packaged, destination, { recursive: true });
  const executable = path.join(destination, 'Local Companion.exe');
  const startMenu = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming'), 'Microsoft/Windows/Start Menu/Programs/Local Companion.lnk');
  shortcut(executable, startMenu);
  console.log(`Built ${executable}\nStart Menu shortcut: ${startMenu}`);
}

module.exports = { compileHelper, main };
if (require.main === module) main().catch(e => { console.error(e.message); process.exitCode = 1; });
