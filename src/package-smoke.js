const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

async function smokeRemoteSidecar() {
  const platform = process.platform;
  const name = platform === 'win32' ? 'codepet-remote.exe' : 'codepet-remote';
  const executable = path.join(process.resourcesPath, 'codepet-remote', `${platform}-${process.arch}`, name);
  const { stderr } = await promisify(execFile)(executable, ['--help'], { timeout: 10000, windowsHide: true });
  if (!stderr.includes('-bridge-port')) throw new Error('Packaged remote connection program did not start');
}

async function smokeTerminal() {
  const { startWorkspaceTerminal } = require('./chat/chat-workspace-terminal');
  for (const asset of ['xterm/css/xterm.css', 'xterm/lib/xterm.js', 'addon-fit/lib/addon-fit.js', 'addon-search/lib/addon-search.js']) {
    fs.accessSync(path.join(__dirname, '..', 'node_modules', '@xterm', asset), fs.constants.R_OK);
  }
  const windows = process.platform === 'win32';
  let terminal;
  let timer;
  let output = '';
  try {
    await new Promise((resolve, reject) => {
      terminal = startWorkspaceTerminal(require('node:os').tmpdir(), { cols: 100, rows: 24 }, (event) => {
        if (event.done) {
          if (event.code === 0 && output.includes('codepet-pty-ready')) resolve();
          else reject(new Error(`Packaged PTY exited without a response (${event.code})`));
        } else {
          output = (output + event.text).slice(-4096);
          terminal.acknowledge(event.sequence);
        }
      });
      if (terminal.fallback) return reject(terminal.error);
      timer = setTimeout(() => reject(new Error('Packaged PTY timed out')), 10000);
      terminal.resize(96, 26);
      terminal.write(windows ? "Write-Output ('codepet-' + 'pty-ready'); exit\r" : "echo codepet-'pty-ready'; exit\r");
    });
  } finally {
    clearTimeout(timer);
    terminal?.stop?.();
  }
}

// Exercise dynamic imports from the shipped ASAR. Shiki also imports runtime
// code (ShikiError) from @shikijs/types, even though we omit declarations.
async function smokeSyntax() {
  const { SUPPORTED_LANGS, highlightCode } = require('./chat-syntax');
  const code = 'const answer = 42;';
  for (const lang of SUPPORTED_LANGS) {
    const result = await highlightCode({ code, lang });
    if (!result.ok || result.lines[0].map(token => token[0]).join('') !== code ||
        (lang === 'javascript' && !result.lines[0].some(token => token[1] || token[2]))) {
      throw new Error('Packaged syntax highlighting failed for ' + lang);
    }
  }
}

async function runPackageSmoke({app, BrowserWindow, ipcMain}, output) {
  // An exclude-only platform matcher makes electron-builder include **/*.
  // Inspect the actual archive, including builds from a nonempty workspace.
  const allowed = new Set(['THIRD_PARTY_NOTICES.md', 'build', 'package.json', 'src', 'node_modules']);
  const unexpected = fs.readdirSync(app.getAppPath()).filter(name => !allowed.has(name));
  if (unexpected.length) throw new Error('Unexpected package contents: ' + unexpected.join(', '));
  ipcMain.handle('codepet:package-smoke', () => app.getVersion());
  const win = new BrowserWindow({show:false, webPreferences:{preload:path.join(__dirname,'package-smoke-preload.js'), contextIsolation:true, sandbox:true}});
  try {
    await win.loadURL('data:text/html,<title>CodePet package smoke</title>');
    const version = await win.webContents.executeJavaScript('window.packageSmoke.ping()');
    if (version !== app.getVersion()) throw new Error('Packaged IPC version mismatch');
    await smokeTerminal();
    await smokeRemoteSidecar();
    await smokeSyntax();
    fs.writeFileSync(output, JSON.stringify({ready:true, ipc:true, terminal:true, remoteSidecar:true, syntax:true, version}));
  } finally { win.destroy(); ipcMain.removeHandler('codepet:package-smoke'); }
  app.quit();
}
module.exports = {runPackageSmoke};
