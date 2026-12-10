// Cross-platform helpers: finding tools on PATH, per-OS folders, hardware decode and install hints.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const WIN = process.platform === 'win32';
const MAC = process.platform === 'darwin';

// Extra places tools live that a GUI-launched app's PATH may not include.
const EXTRA_DIRS = WIN
  ? [path.join(os.homedir(), 'scoop', 'shims'), 'C:\\ProgramData\\chocolatey\\bin', path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links')]
  : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];

/** Directories to search, PATH first, then the usual package-manager folders. */
function searchDirs() {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const d of EXTRA_DIRS) if (d && !dirs.includes(d)) dirs.push(d);
  return dirs;
}

/** Find an executable by name. On Windows only real executables (.exe/.com) are returned, so spawn() works without a shell. */
function which(name, { exts } = {}) {
  const ex = WIN ? (exts || ['.exe', '.com']) : [''];
  for (const dir of searchDirs()) {
    for (const e of ex) {
      const p = path.join(dir, name + e);
      try { if (fs.statSync(p).isFile()) return p; } catch { /* not here */ }
    }
  }
  return null;
}

function ffmpegPath() { return which('ffmpeg'); }

/** ffmpeg hardware-decode flag for this OS. */
const HWACCEL = MAC ? ['-hwaccel', 'videotoolbox'] : WIN ? ['-hwaccel', 'auto'] : [];

/** Per-user application data folder (stems env, caches). */
const APP_DIR = MAC
  ? path.join(os.homedir(), 'Library', 'Application Support', 'Phosphene')
  : WIN
    ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Phosphene')
    : path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'Phosphene');

/** The user's video folder (macOS: Movies, Windows/Linux: Videos). */
const VIDEOS_DIR = path.join(os.homedir(), MAC ? 'Movies' : 'Videos');

const FFMPEG_HINT = MAC ? 'brew install ffmpeg' : WIN ? 'winget install ffmpeg, or scoop install ffmpeg' : 'your package manager';
const MACHINE = MAC ? 'Mac' : 'computer';

module.exports = { WIN, MAC, which, searchDirs, ffmpegPath, HWACCEL, APP_DIR, VIDEOS_DIR, FFMPEG_HINT, MACHINE };
