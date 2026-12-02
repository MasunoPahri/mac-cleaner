'use strict';
/**
 * Scan + clean logic. Pure Node, no Electron imports, so it can be unit-tested
 * with a fake `exec` and `trash`.
 *
 * Security model:
 *  - Every shell command is a fixed string written in this file. Paths that come
 *    back from command output are validated with isInside() and single-quoted
 *    before they are ever used again.
 *  - The UI only ever receives item IDs + display data. To clean, it sends IDs;
 *    the actions themselves never leave this module.
 */

// System tools first so a user-writable bin dir can't shadow rm/du/find.
// Abort if HOME is empty or "/" so "$HOME/Library/..." can never become a system path.
const PREFIX =
  'export PATH="/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin:$HOME/.docker/bin:/Applications/Docker.app/Contents/Resources/bin"; ' +
  'case "$HOME" in ""|"/") echo "HOME is not set safely" >&2; exit 97;; esac; ';

const CATEGORIES = {
  docker:    { title: 'Docker',            color: '#2496ED', icon: 'docker',    blurb: 'Unused images and build leftovers.' },
  dev:       { title: 'Developer caches',  color: '#8B5CF6', icon: 'code',      blurb: 'npm, Gradle, Homebrew, editors and more. Rebuilt automatically.' },
  apps:      { title: 'App caches',        color: '#F59E0B', icon: 'apps',      blurb: 'Temporary files apps keep around. Rebuilt when needed.' },
  system:    { title: 'System clutter',    color: '#10B981', icon: 'system',    blurb: 'Logs, Xcode leftovers, old device backups and the Trash.' },
  downloads: { title: 'Downloads',         color: '#EF4444', icon: 'downloads', blurb: 'Installers and large files. Moved to the Trash, not deleted.' }
};

const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";

function isInside(p, dir, directChildOnly) {
  if (typeof p !== 'string' || !dir || /[\n\r\0]/.test(p) || !p.startsWith(dir + '/')) return false;
  const rest = p.slice(dir.length + 1).split('/');
  if (rest.some((s) => s === '' || s === '.' || s === '..')) return false;
  return directChildOnly ? rest.length === 1 : true;
}

function parseSize(s) {
  const m = /([\d.]+)\s*([KMGT]?B)/i.exec(s || '');
  if (!m) return 0;
  const mult = { B: 1, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 }[m[2].toUpperCase()] || 1;
  return parseFloat(m[1]) * mult;
}

// "123\t/path" lines from du. Tab-separated on both BSD and GNU du.
function parseDu(out) {
  return String(out || '').split('\n').map((l) => {
    const m = /^(\d+)\t(.+)$/.exec(l);
    return m ? { bytes: +m[1] * 1024, path: m[2] } : null;
  }).filter(Boolean);
}

const FIXED = [
  { id: 'npm',      cat: 'dev', rec: true,  title: 'npm cache', desc: 'Re-downloaded on the next npm install.',
    paths: ['"$HOME/.npm/_cacache"', '"$HOME/.npm/_npx"'], clean: 'rm -rf "$HOME/.npm/_cacache" "$HOME/.npm/_npx"' },
  { id: 'gradle',   cat: 'dev', rec: true,  title: 'Gradle cache', desc: 'The next Android build takes longer once.',
    paths: ['"$HOME/.gradle/caches"'], clean: 'rm -rf "$HOME/.gradle/caches"' },
  { id: 'uv',       cat: 'dev', rec: true,  title: 'uv (Python) cache', desc: 'Python packages are fetched again when needed.',
    paths: ['"$HOME/.cache/uv"'], clean: '(uv cache clean >/dev/null 2>&1 || true); rm -rf "$HOME/.cache/uv"' },
  { id: 'pip',      cat: 'dev', rec: true,  title: 'pip cache', desc: 'Python packages are fetched again when needed.',
    paths: ['"$HOME/Library/Caches/pip"'], clean: 'rm -rf "$HOME/Library/Caches/pip"' },
  { id: 'yarn',     cat: 'dev', rec: true,  title: 'Yarn cache', desc: 'Re-downloaded on the next yarn install.',
    paths: ['"$HOME/Library/Caches/Yarn"'], clean: 'rm -rf "$HOME/Library/Caches/Yarn"' },
  { id: 'brew',     cat: 'dev', rec: true,  title: 'Homebrew cache', desc: 'Old downloaded installers.',
    paths: ['"$HOME/Library/Caches/Homebrew"'], clean: '(brew cleanup -s >/dev/null 2>&1 || true); rm -rf "$HOME/Library/Caches/Homebrew"' },
  { id: 'editors',  cat: 'dev', rec: true,  title: 'VS Code / Cursor caches', desc: 'Editor caches and logs. Settings and extensions stay.',
    paths: ['Code', 'Cursor'].flatMap((d) => ['Cache', 'CachedData', 'CachedExtensionVSIXs', 'logs'].map((s) => `"$HOME/Library/Application Support/${d}/${s}"`)),
    clean: 'for d in Code Cursor; do for s in Cache CachedData CachedExtensionVSIXs logs; do rm -rf "$HOME/Library/Application Support/$d/$s"; done; done' },
  { id: 'pnpm',     cat: 'dev', rec: false, title: 'pnpm cache', desc: 'Optional.',
    paths: ['"$HOME/Library/Caches/pnpm"'], clean: 'rm -rf "$HOME/Library/Caches/pnpm"' },
  { id: 'pub',      cat: 'dev', rec: false, title: 'Dart / Flutter pub cache', desc: 'Needs internet on the next pub get.',
    paths: ['"$HOME/.pub-cache/hosted"'], clean: 'rm -rf "$HOME/.pub-cache/hosted"' },
  { id: 'pw',       cat: 'dev', rec: false, title: 'Playwright browsers', desc: 'Tests will download browsers again.',
    paths: ['"$HOME/Library/Caches/ms-playwright"'], clean: 'rm -rf "$HOME/Library/Caches/ms-playwright"' },
  { id: 'chrome',   cat: 'apps', rec: true, title: 'Google Chrome cache', desc: 'Quit Chrome first. Logins and bookmarks are not affected.',
    paths: ['"$HOME/Library/Caches/Google/Chrome"'], clean: 'rm -rf "$HOME/Library/Caches/Google/Chrome"' },
  { id: 'logs',     cat: 'system', rec: true,  title: 'App logs and crash reports', desc: 'Apps create new ones as needed.',
    paths: ['"$HOME/Library/Logs"'], clean: 'rm -rf "$HOME/Library/Logs/"*' },
  { id: 'xcode-dd', cat: 'system', rec: true,  title: 'Xcode DerivedData', desc: 'Build output. Rebuilt on the next build.',
    paths: ['"$HOME/Library/Developer/Xcode/DerivedData"'], clean: 'rm -rf "$HOME/Library/Developer/Xcode/DerivedData/"*' },
  { id: 'sim',      cat: 'system', rec: true,  title: 'iOS Simulator caches', desc: 'Cache only, not your simulators.',
    paths: ['"$HOME/Library/Developer/CoreSimulator/Caches"'], clean: 'rm -rf "$HOME/Library/Developer/CoreSimulator/Caches/"*' },
  { id: 'xcode-ds', cat: 'system', rec: false, title: 'Xcode iOS DeviceSupport', desc: 'Re-created when you plug in a device.',
    paths: ['"$HOME/Library/Developer/Xcode/iOS DeviceSupport"'], clean: 'rm -rf "$HOME/Library/Developer/Xcode/iOS DeviceSupport/"*' },
  { id: 'trash',    cat: 'system', rec: false, last: true, title: 'Empty the Trash', desc: 'Permanent. Runs last, after other items are moved there.',
    paths: ['"$HOME/.Trash"'], clean: 'rm -rf "$HOME/.Trash/"* "$HOME/.Trash/".[!.]*' }
];

const HANDLED_CACHE_DIRS = new Set(['Google', 'Homebrew', 'pnpm', 'ms-playwright', 'pip', 'Yarn']);
const SAFE_APP_CACHES = new Set(['typescript', 'node-gyp', 'composer', 'ms-playwright-go', 'go-build', 'SentryCrash']);
const isProtectedCache = (n) =>
  /^com\.apple\./i.test(n) || /anthropic|claude/i.test(n) ||
  /^(CloudKit|com\.microsoft\.OneDrive|OneDrive|FamilyCircle|PassKit|askpermissiond|TemporaryItems|com\.github\.Electron|mac-cleaner)$/i.test(n);

/**
 * @param {object} deps
 * @param {(cmd:string, timeoutMs?:number)=>Promise<{stdout:string,stderr:string,code:number|null}>} deps.exec  runs `bash -c PREFIX+cmd`
 * @param {(path:string)=>Promise<void>} deps.trash  move one path to the Trash
 * @param {string} deps.home  absolute home directory
 */
function createScanner({ exec, trash, home }) {
  const HOME = String(home || '').replace(/\/+$/, '');
  if (!HOME.startsWith('/') || HOME === '') throw new Error('Unsafe home directory');

  let actions = new Map(); // id -> { run, last }

  const sh = async (cmd, timeout = 120000) => {
    try {
      const r = await exec(PREFIX + cmd, timeout);
      return { out: r.stdout || '', err: r.stderr || '', code: r.code };
    } catch (e) {
      return { out: '', err: String((e && e.message) || e), code: -1 };
    }
  };

  async function freeBytes() {
    const r = await sh("df -k /System/Volumes/Data 2>/dev/null | tail -1 | awk '{print $4*1024, $2*1024}'");
    const [free, total] = r.out.trim().split(/\s+/).map(Number);
    return { free: free || 0, total: total || 0 };
  }

  async function system() {
    const disk = await freeBytes();
    const swap = (await sh('sysctl -n vm.swapusage')).out;
    const mem = (await sh('memory_pressure 2>/dev/null | tail -1')).out;
    const used = /used = ([\d.]+)M/.exec(swap);
    const pct = /(\d+)%/.exec(mem);
    return { ...disk, swapUsed: used ? parseFloat(used[1]) * 1048576 : null, memFreePct: pct ? +pct[1] : null };
  }

  const trashAll = (paths) => async () => {
    const bad = [];
    for (const p of paths) { try { await trash(p); } catch (e) { bad.push(String((e && e.message) || e)); } }
    return { out: `${paths.length - bad.length} moved to Trash`, err: bad.join('; '), code: bad.length ? 1 : 0 };
  };

  async function scan(onProgress = () => {}) {
    const items = [];
    actions = new Map();
    const add = (it, run) => { items.push(it); actions.set(it.id, { run, last: !!it.last }); };
    const steps = ['Docker', 'Developer caches', 'App caches', 'System clutter', 'Downloads'];
    let step = 0;
    const tick = (label) => onProgress({ label, step: ++step, total: steps.length, found: items.reduce((a, i) => a + i.bytes, 0) });

    // Docker
    tick('Looking at Docker…');
    const dockerOk = (await sh('docker info >/dev/null 2>&1 && echo ok', 20000)).out.includes('ok');
    if (dockerOk) {
      const used = new Set((await sh("docker ps -a --format '{{.Image}}'")).out.split('\n').map((s) => s.trim()).filter(Boolean));
      const pub = (await sh("docker images --format '{{.Repository}}:{{.Tag}}|{{.Size}}' | grep '^public.ecr.aws/'")).out
        .split('\n').filter(Boolean)
        .map((l) => { const [ref, size] = l.split('|'); return { ref, bytes: parseSize(size) }; })
        .filter((i) => /^public\.ecr\.aws\/[a-z0-9._/-]+:[A-Za-z0-9._-]+$/.test(i.ref))
        .filter((i) => !used.has(i.ref) && !used.has(i.ref.replace(/:latest$/, '')));
      if (pub.length) add({ id: 'docker-public', cat: 'docker', rec: true, title: 'Unused public images',
        desc: `${pub.length} public.ecr.aws images no container uses. Images you built are never touched.`,
        bytes: pub.reduce((a, i) => a + i.bytes, 0) },
        () => sh('docker rmi ' + pub.map((i) => q(i.ref)).join(' ') + ' 2>&1', 300000));
      const dang = (await sh("docker images -f dangling=true --format '{{.ID}}|{{.Size}}'")).out.split('\n').filter(Boolean);
      if (dang.length) add({ id: 'docker-dangling', cat: 'docker', rec: true, title: 'Dangling images',
        desc: `${dang.length} unnamed leftovers from old builds.`, bytes: dang.reduce((a, l) => a + parseSize(l.split('|')[1]), 0) },
        () => sh('docker image prune -f 2>&1', 300000));
      const bc = (await sh("docker system df --format '{{.Type}}|{{.Reclaimable}}' | grep -i 'build cache'")).out.trim();
      const bcBytes = parseSize(bc.split('|')[1]);
      if (bcBytes > 50e6) add({ id: 'docker-build', cat: 'docker', rec: false, title: 'Build cache',
        desc: 'The next docker build is slower while it rebuilds.', bytes: bcBytes },
        () => sh('docker builder prune -f 2>&1', 300000));
    }

    const measureFixed = async (cat) => {
      for (const c of FIXED.filter((f) => f.cat === cat)) {
        const r = await sh('du -sk ' + c.paths.join(' ') + " 2>/dev/null | awk '{s+=$1} END{print s*1024+0}'", 180000);
        const bytes = parseFloat(r.out) || 0;
        if (bytes > 20e6) add({ id: c.id, cat: c.cat, rec: c.rec, last: !!c.last, title: c.title, desc: c.desc, bytes },
          () => sh(c.clean + ' 2>&1', 300000));
      }
    };

    tick('Measuring developer caches…');
    await measureFixed('dev');

    // App caches: fixed ones, then every other folder in ~/Library/Caches one by one
    tick('Measuring app caches…');
    await measureFixed('apps');
    const cacheDir = HOME + '/Library/Caches';
    for (const { bytes, path } of parseDu((await sh('du -sk "$HOME/Library/Caches"/* 2>/dev/null | sort -rn | head -40', 180000)).out)) {
      if (!isInside(path, cacheDir, true)) continue; // blocks faked lines from names containing newlines, and ".."
      const name = path.split('/').pop();
      if (bytes < 100e6 || HANDLED_CACHE_DIRS.has(name) || isProtectedCache(name)) continue;
      const rec = SAFE_APP_CACHES.has(name);
      add({ id: 'app:' + name, cat: 'apps', rec, title: name,
        desc: /spotify/i.test(name) ? 'May include Spotify offline downloads.' : 'Rebuilt by the app when needed.', bytes },
        () => sh('rm -rf ' + q(path) + ' 2>&1', 300000));
    }

    // System clutter + iPhone / iPad backups
    tick('Checking system clutter…');
    await measureFixed('system');
    const bkDir = HOME + '/Library/Application Support/MobileSync/Backup';
    const bk = parseDu((await sh('du -sk "$HOME/Library/Application Support/MobileSync/Backup"/* 2>/dev/null', 180000)).out)
      .filter((b) => isInside(b.path, bkDir, true));
    if (bk.length) add({ id: 'ios-backups', cat: 'system', rec: false, title: 'Old iPhone / iPad backups',
      desc: `${bk.length} backup(s). Moved to the Trash. Make sure you don't need them.`, bytes: bk.reduce((a, b) => a + b.bytes, 0) },
      trashAll(bk.map((b) => b.path)));

    // Downloads
    tick('Looking in Downloads…');
    const dlDir = HOME + '/Downloads';
    const inst = parseDu((await sh("find \"$HOME/Downloads\" -maxdepth 1 \\( -iname '*.dmg' -o -iname '*.pkg' \\) -exec du -sk {} + 2>/dev/null", 180000)).out)
      .filter((d) => isInside(d.path, dlDir, true) && /\.(dmg|pkg)$/i.test(d.path));
    if (inst.length) add({ id: 'installers', cat: 'downloads', rec: true, title: 'Installers (.dmg, .pkg)',
      desc: `${inst.length} file(s). Moved to the Trash.`, bytes: inst.reduce((a, d) => a + d.bytes, 0) },
      trashAll(inst.map((d) => d.path)));
    const big = parseDu((await sh("find \"$HOME/Downloads\" -maxdepth 2 -type f -size +500M ! -iname '*.dmg' ! -iname '*.pkg' ! -iname '*.sql' ! -iname '.env*' ! -iname '*.pem' ! -iname '*.key' ! -iname '*.sqlite*' ! -iname '*.db' -exec du -sk {} + 2>/dev/null", 180000)).out)
      .filter((d) => isInside(d.path, dlDir, false));
    for (const d of big) add({ id: 'big:' + d.path, cat: 'downloads', rec: false, title: d.path.split('/').pop(),
      desc: 'Large file. Moved to the Trash if selected.', bytes: d.bytes }, trashAll([d.path]));

    onProgress({ label: 'Done', step: steps.length, total: steps.length, found: items.reduce((a, i) => a + i.bytes, 0) });
    return { items, categories: CATEGORIES, docker: dockerOk };
  }

  /** @param {string[]} ids */
  async function clean(ids, onProgress = () => {}) {
    if (!Array.isArray(ids)) throw new Error('ids must be an array');
    const unique = [...new Set(ids.filter((i) => typeof i === 'string' && actions.has(i)))];
    unique.sort((a, b) => (actions.get(a).last ? 1 : 0) - (actions.get(b).last ? 1 : 0));
    const before = await freeBytes();
    if (!unique.length) return { results: [], before: before.free, after: before.free, total: before.total };
    const results = [];
    for (let i = 0; i < unique.length; i++) {
      const id = unique[i];
      onProgress({ id, index: i, total: unique.length });
      let r;
      try { r = await actions.get(id).run(); } catch (e) { r = { out: '', err: String((e && e.message) || e), code: 1 }; }
      results.push({ id, ok: r.code === 0, detail: ((r.code === 0 ? r.out : r.err || r.out) || '').trim().split('\n').slice(-2).join(' ').slice(0, 200) });
    }
    actions = new Map(); // a scan is single-use: force a fresh scan before the next clean
    const after = await freeBytes();
    return { results, before: before.free, after: after.free, total: after.total };
  }

  return { scan, clean, system };
}

module.exports = { createScanner, isInside, parseSize, parseDu, q, PREFIX, CATEGORIES };
