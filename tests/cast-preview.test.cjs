const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { buildPreview } = require('../scripts/build-cast-preview.cjs');

const root = path.resolve(__dirname, '..');

test('the Pages artifact is public-only and keeps the Cast routes and local images', (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cast-pages-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const out = path.join(temp, 'preview');
  buildPreview(root, out);

  for (const resource of ['index.html', 'cast-category.html', 'cast-men.html', 'cast-women.html',
    'cast-boys.html', 'cast-girls.html', 'cast-senior-men.html', 'cast-senior-women.html',
    'photographers.html', 'cast-data.js', 'assets/rana-left-20260926.jpg',
    'assets/ahd-photographer.webp', 'assets/cast-editorial/tap-focus.svg', '404.html']) {
    assert.ok(fs.statSync(path.join(out, resource)).size, resource);
  }
  for (const excluded of ['.git', '.env', 'CNAME', 'api', 'functions', 'supabase', 'lib', 'tests',
    'cast-admin.html', 'cast-register.html', 'cast-edit.html', 'dist', 'vercel.json']) {
    assert.ok(!fs.existsSync(path.join(out, excluded)), excluded);
  }
  const sourceCatalog = fs.readFileSync(path.join(root, 'cast-data.js'), 'utf8');
  const catalog = fs.readFileSync(path.join(out, 'cast-data.js'), 'utf8');
  assert.equal(catalog, sourceCatalog.replaceAll(
    'https://anas3719.github.io/cast/assets/rana-left-20260926.jpg', 'assets/rana-left-20260926.jpg',
  ));
  assert.doesNotMatch(fs.readFileSync(path.join(out, '404.html'), 'utf8'), /<script|<form/);
  assert.match(fs.readFileSync(path.join(out, '_headers'), 'utf8'), /noindex[\s\S]+connect-src 'none'; form-action 'none'/);
  assert.throws(() => buildPreview(root, out), { code: 'EEXIST' });
  for (const page of ['index.html', 'cast.html']) {
    assert.match(fs.readFileSync(path.join(out, page), 'utf8'), /href="cast-cover-font\.css"/);
  }
  for (const page of ['cast-men.html', 'cast-category.html', 'photographers.html']) {
    assert.doesNotMatch(fs.readFileSync(path.join(out, page), 'utf8'), /cast-cover-font\.css/);
  }
  assert.match(fs.readFileSync(path.join(out, 'cast-cover-font.css'), 'utf8'),
    /\.cast-home-page \.cast-home-hero h1 \{[^}]*font-family: "Reem Kufi"[^}]*font-weight: 700/);
  assert.ok(fs.statSync(path.join(out, 'assets/cast-editorial/reemkufi.ttf')).size > 0);
  assert.match(fs.readFileSync(path.join(out, 'assets/cast-editorial/reemkufi-OFL.txt'), 'utf8'), /SIL OPEN FONT LICENSE/i);
});

test('a later source build serves changed synthetic catalog data without changing the first build', (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cast-pages-refresh-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const source = path.join(temp, 'source');
  buildPreview(root, source);
  const filename = path.join(source, 'cast-data.js');
  const original = fs.readFileSync(filename, 'utf8');
  const catalog = 'window.castMembers = [{"id":"fixture-only","name":"Preview fixture V1"}];\n';
  fs.writeFileSync(filename, catalog);
  buildPreview(source, path.join(temp, 'v1'));
  fs.writeFileSync(filename, catalog.replace('V1', 'V2'));
  buildPreview(source, path.join(temp, 'v2'));

  for (const [directory, name] of [['v1', 'Preview fixture V1'], ['v2', 'Preview fixture V2']]) {
    const sandbox = { window: {} };
    vm.runInNewContext(fs.readFileSync(path.join(temp, directory, 'cast-data.js'), 'utf8'), sandbox);
    assert.equal(sandbox.window.castMembers[0].name, name);
  }
  assert.doesNotMatch(original, /fixture-only/);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'cast-data.js'), 'utf8'), /fixture-only/);
});
