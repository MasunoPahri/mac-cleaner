'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('child_process');
const { createScanner, isInside, parseSize, q, PREFIX } = require('../lib/scanner');

const HOME = '/Users/test';
const NL = '\n';

// Fake shell: returns canned output per command, records what ran.
function fakeMac(overrides = {}) {
  const ran = [], trashed = [];
  const out = (cmd) => {
    for (const [k, v] of Object.entries(overrides)) if (cmd.includes(k)) return v;
    if (cmd.includes('df -k')) return '50000000000 500000000000';
    if (cmd.includes('vm.swapusage')) return 'total = 2048.00M  used = 1024.00M  free = 1024.00M';
    if (cmd.includes('memory_pressure')) return 'System-wide memory free percentage: 41%';
    if (cmd.includes('docker info')) return 'ok';
    if (cmd.includes('docker ps -a')) return 'public.ecr.aws/supabase/postgres:15.1' + NL + 'myapp:dev';
    if (cmd.includes("grep '^public.ecr.aws/'")) return [
      'public.ecr.aws/supabase/postgres:15.1|1.69GB',
      'public.ecr.aws/supabase/studio:2026|1.64GB',
      'public.ecr.aws/x/y:<none>|10MB',
      "public.ecr.aws/evil/a:b';rm -rf ~;'|1MB"
    ].join(NL);
    if (cmd.includes('dangling=true')) return 'abc|200MB';
    if (cmd.includes('system df')) return 'Build Cache|1.2GB (100%)';
    if (cmd.includes('"$HOME/Library/Caches"/*')) return [
      '5000000\t' + HOME + '/Library/Caches/typescript',
      '4000000\t' + HOME + '/Library/Caches/com.spotify.client',
      '3000000\t' + HOME + '/Library/Caches/com.anthropic.claudefordesktop',
      '2000000\t' + HOME + '/Library/Caches/com.apple.Safari',
      '100\t' + HOME + '/Library/Caches/x',           // a folder named "x\n9999999\t/Users/test" ...
      '9999999\t' + HOME,                              // ... fakes this line
      '9999999\t' + HOME + '/Library/Caches/../../Documents'
    ].join(NL);
    if (cmd.includes('MobileSync')) return '3000000\t' + HOME + '/Library/Application Support/MobileSync/Backup/ABC' + NL + '3000000\t/etc';
    if (cmd.includes("-iname '*.dmg' -o")) return '700000\t' + HOME + '/Downloads/App.dmg' + NL + '500\t' + HOME + '/Downloads/Tool.pkg' + NL + '999\t' + HOME + '/Documents/secret.dmg';
    if (cmd.includes('-size +500M')) return '900000\t' + HOME + '/Downloads/movie.mkv' + NL + '900000\t' + HOME + '/Downloads/../.ssh/id_rsa';
    if (cmd.includes("awk '{s+=$1}")) return '60000000';
    return '';
  };
  const exec = async (full) => {
    assert.ok(full.startsWith(PREFIX), 'every command must carry the PATH/HOME guard');
    const cmd = full.slice(PREFIX.length);
    ran.push(cmd);
    return { stdout: out(cmd), stderr: '', code: 0 };
  };
  const trash = async (p) => { trashed.push(p); };
  return { ran, trashed, scanner: createScanner({ exec, trash, home: HOME }) };
}

const DANGER = /rm -rf '\/Users\/test'( |$)|Documents|\/etc|\.ssh|evil|anthropic|com\.apple/;

test('isInside rejects traversal, newlines and lookalike prefixes', () => {
  assert.ok(isInside('/Users/test/Downloads/a.dmg', '/Users/test/Downloads', true));
  assert.ok(!isInside('/Users/test/Downloads/../.ssh/id', '/Users/test/Downloads', false));
  assert.ok(!isInside('/Users/test/Downloads', '/Users/test/Downloads', false));
  assert.ok(!isInside('/Users/test/Downloads2/a', '/Users/test/Downloads', false));
  assert.ok(!isInside('/Users/test/Downloads/a\nb', '/Users/test/Downloads', false));
  assert.ok(!isInside('/Users/test/Downloads/sub/a', '/Users/test/Downloads', true));
  assert.ok(!isInside('/Users/test/Downloads//a', '/Users/test/Downloads', false));
});

test('parseSize understands docker sizes', () => {
  assert.strictEqual(parseSize('1.5GB'), 1.5e9);
  assert.strictEqual(parseSize('200MB'), 200e6);
  assert.strictEqual(parseSize('12kB'), 12e3);
  assert.strictEqual(parseSize('nonsense'), 0);
});

test('q() single-quotes safely for bash', () => {
  const evil = "a'; touch /tmp/pwned_mc; echo '";
  const res = execFileSync('/bin/bash', ['-c', 'printf %s ' + q(evil)]).toString();
  assert.strictEqual(res, evil);
});

test('PREFIX refuses to run with an empty or root HOME', () => {
  for (const h of ['', '/']) {
    let code = 0;
    try { execFileSync('/bin/bash', ['-c', PREFIX + 'echo ran'], { env: { ...process.env, HOME: h }, stdio: 'pipe' }); }
    catch (e) { code = e.status; }
    assert.strictEqual(code, 97, `HOME="${h}" must abort`);
  }
  const ok = execFileSync('/bin/bash', ['-c', PREFIX + 'echo ran'], { env: { ...process.env, HOME: '/tmp' } }).toString().trim();
  assert.strictEqual(ok, 'ran');
});

test('createScanner refuses an unsafe home', () => {
  assert.throws(() => createScanner({ exec: async () => ({}), trash: async () => {}, home: '' }));
  assert.throws(() => createScanner({ exec: async () => ({}), trash: async () => {}, home: 'relative/path' }));
});

test('scan lists only safe, validated items', async () => {
  const { scanner } = fakeMac();
  const progress = [];
  const { items } = await scanner.scan((p) => progress.push(p.step));
  const ids = items.map((i) => i.id);
  assert.ok(ids.includes('docker-public'));
  assert.ok(ids.includes('app:typescript'));
  assert.ok(ids.includes('app:com.spotify.client'));
  assert.ok(!ids.some((i) => /anthropic|com\.apple|Documents|\.ssh|\/etc/.test(i)), 'protected or forged paths must not be listed');
  assert.ok(!ids.includes('app:test'), 'forged "$HOME" line must be dropped');
  const pub = items.find((i) => i.id === 'docker-public');
  assert.match(pub.desc, /^1 /, 'only the unused, well-formed image is offered');
  assert.deepStrictEqual(progress, [1, 2, 3, 4, 5, 5], 'progress steps advance in order');
  for (const i of items) assert.ok(!('run' in i), 'actions never leave the scanner');
});

test('recommended defaults are conservative', async () => {
  const { scanner } = fakeMac();
  const { items } = await scanner.scan();
  const rec = new Map(items.map((i) => [i.id, i.rec]));
  assert.strictEqual(rec.get('trash'), false);
  assert.strictEqual(rec.get('ios-backups'), false);
  assert.strictEqual(rec.get('docker-build'), false);
  assert.strictEqual(rec.get('app:com.spotify.client'), false);
  assert.strictEqual(rec.get('big:' + HOME + '/Downloads/movie.mkv'), false);
});

test('clean runs only known IDs, never dangerous targets, and empties Trash last', async () => {
  const { scanner, ran, trashed } = fakeMac();
  const { items } = await scanner.scan();
  const ids = ['trash', ...items.map((i) => i.id), 'rm -rf /', '../../etc', 'unknown'];
  ran.length = 0;
  const r = await scanner.clean(ids);
  const cleanCmds = ran.filter((c) => /^(rm |docker (rmi|image prune|builder)|\(uv|\(brew|for d in)/.test(c));
  assert.ok(!cleanCmds.some((c) => DANGER.test(c)), 'no dangerous rm: ' + cleanCmds.filter((c) => DANGER.test(c)));
  assert.ok(!trashed.some((p) => DANGER.test(p)), 'no dangerous trash: ' + trashed);
  assert.ok(cleanCmds[cleanCmds.length - 1].includes('.Trash'), 'Trash is emptied last');
  assert.ok(trashed.includes(HOME + '/Downloads/App.dmg'));
  assert.ok(cleanCmds.some((c) => c === "docker rmi 'public.ecr.aws/supabase/studio:2026' 2>&1"));
  assert.strictEqual(r.results.length, items.length, 'unknown IDs are ignored');
});

test('a scan is single-use: clean without a fresh scan does nothing', async () => {
  const { scanner, ran } = fakeMac();
  const { items } = await scanner.scan();
  await scanner.clean([items[0].id]);
  ran.length = 0;
  const r = await scanner.clean(items.map((i) => i.id));
  assert.strictEqual(r.results.length, 0);
  assert.ok(!ran.some((c) => /^rm |docker rmi/.test(c)));
});

test('clean rejects non-array input', async () => {
  const { scanner } = fakeMac();
  await scanner.scan();
  await assert.rejects(() => scanner.clean('trash'));
});

test('a failing action is reported, others still run', async () => {
  let calls = 0;
  const { scanner } = fakeMac();
  const s = createScanner({
    home: HOME,
    trash: async () => { throw new Error('Operation not permitted'); },
    exec: async (full) => { calls++; return { stdout: full.includes('df -k') ? '1 2' : full.includes("grep '^public.ecr.aws/'") ? '' : full.includes("awk '{s+=$1}") ? '60000000' : full.includes("-iname '*.dmg' -o") ? '700000\t' + HOME + '/Downloads/App.dmg' : '', stderr: '', code: 0 }; }
  });
  const { items } = await s.scan();
  const r = await s.clean(items.map((i) => i.id));
  const inst = r.results.find((x) => x.id === 'installers');
  assert.strictEqual(inst.ok, false);
  assert.match(inst.detail, /not permitted/);
  assert.ok(r.results.some((x) => x.ok));
  assert.ok(scanner && calls > 0);
});
