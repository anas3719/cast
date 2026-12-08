const fs = require('node:fs');
const path = require('node:path');

const publicFiles = [
  'index.html', 'cast.html', 'cast-category.html', 'cast-men.html',
  'cast-women.html', 'cast-boys.html', 'cast-girls.html', 'cast-senior-men.html',
  'cast-senior-women.html', 'photographers.html', 'cast-styles.css',
  'cast-editorial.css', 'cast-cover-font.css', 'cast-editorial.js', 'cast.js', 'cast-categories.js',
  'cast-site-settings.js', 'cast-data.js', 'photographers.js',
  'photographers-data.js', 'assets/rana-left-20260926.jpg',
  'assets/osama-photographer.png', 'assets/ahd-photographer.webp',
  'assets/cast-editorial/NotoSansArabic-variable.ttf',
  'assets/cast-editorial/OFL-NotoSansArabic.txt',
  'assets/cast-editorial/OFL-Rakkas.txt',
  'assets/cast-editorial/Rakkas-arabic.woff2', 'assets/cast-editorial/paper.png',
  'assets/cast-editorial/reemkufi.ttf', 'assets/cast-editorial/reemkufi-OFL.txt',
  'assets/cast-editorial/camera-pointer.svg', 'assets/cast-editorial/tap-focus.svg',
];

const headers = `/*
  X-Robots-Tag: noindex, nofollow, noarchive
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
  Cache-Control: no-cache
  Content-Security-Policy: base-uri 'none'; connect-src 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'
`;

const unavailable = `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>معاينة الكاست</title><link rel="stylesheet" href="/cast-styles.css">
<link rel="stylesheet" href="/cast-editorial.css"><body class="editorial">
<main class="container"><h1>الصفحة غير متاحة في المعاينة</h1>
<a href="/">الرجوع إلى الكاست</a></main></body></html>\n`;

function buildPreview(source, output) {
  const files = publicFiles.map((name) => {
    const filename = path.join(source, name);
    if (!fs.lstatSync(filename).isFile() ||
        fs.realpathSync(filename) !== path.join(fs.realpathSync(source), name)) {
      throw new Error(`Expected a regular public source file: ${name}`);
    }
    let content = fs.readFileSync(filename);
    if (name === 'cast-data.js') {
      content = content.toString('utf8').replaceAll(
        'https://anas3719.github.io/cast/assets/rana-left-20260926.jpg',
        'assets/rana-left-20260926.jpg',
      );
    }
    return [name, content];
  });

  fs.mkdirSync(output);
  for (const [name, content] of [...files, ['_headers', headers], ['404.html', unavailable]]) {
    const filename = path.join(output, name);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, content, { flag: 'wx' });
  }
}

if (require.main === module) {
  const source = path.resolve(__dirname, '..');
  buildPreview(source, path.join(source, 'dist-cast-preview'));
}

module.exports = { buildPreview };
