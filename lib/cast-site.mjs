import configuration from './cast-sites.json' with { type: 'json' };

const { legacy, custom } = configuration;
export const LEGACY_ORIGIN = legacy.origin;
export const CUSTOM_ORIGIN = custom.origin;

const sites = new Map([
  [LEGACY_ORIGIN, legacy],
  [CUSTOM_ORIGIN, custom],
]);

export function castSite(origin) {
  return sites.get(origin);
}

export function castUrl(origin, page = '') {
  const site = castSite(origin);
  if (!site) throw new Error('Unknown Cast origin');
  return site.origin + site.basePath + page;
}
