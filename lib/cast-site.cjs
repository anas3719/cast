const { legacy, custom } = require('./cast-sites.json');
const sites = new Map([[legacy.origin, legacy], [custom.origin, custom]]);

function castSite(origin) {
  return sites.get(origin);
}

function castUrl(origin, page = '') {
  const site = castSite(origin);
  if (!site) throw new Error('Unknown Cast origin');
  return site.origin + site.basePath + page;
}

module.exports = { LEGACY_ORIGIN: legacy.origin, castSite, castUrl };
