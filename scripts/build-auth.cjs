const fs = require('node:fs');
const { LEGACY_ORIGIN, castUrl } = require('../lib/cast-site.cjs');
const adminUrl = castUrl(process.env.CAST_PUBLIC_ORIGIN ?? LEGACY_ORIGIN, 'cast-admin.html');
fs.mkdirSync('public-service', { recursive: true });
fs.writeFileSync('public-service/index.html', `<!doctype html><meta charset="utf-8"><title>Cast Admin</title><a href="${adminUrl}">Cast Admin</a>`);
