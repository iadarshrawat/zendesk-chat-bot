// Verified from the anonymous Mr Brands Brands page on 2026-11-25.
// A licensed brand's entire range is not evidence of Mr Brands distribution.
export const PORTFOLIO_SOURCE_URL = 'https://www.mrbrands.com/Brands';
export const PORTFOLIO_CHECKED_AT = '2026-11-25';
export const PRODUCT_PORTFOLIO = Object.freeze([
  { key: 'ez-heat', name: 'EZ Heat', aliases: ['EZ-Heat', 'EZHeat'], relationship: 'in_house', families: ['heaters', 'heated blankets'] },
  { key: 'ez-chill', name: 'EZ Chill', aliases: ['EZ-Chill', 'EZChill'], relationship: 'in_house', families: ['fans'] },
  { key: 'elite-security', name: 'Elite Security', aliases: [], relationship: 'in_house', families: ['padlocks', 'door locksets', 'door knobs'] },
  { key: 'grounds-keeper', name: 'Grounds Keeper', aliases: ['GroundsKeeper'], relationship: 'in_house', families: ['garden tools', 'shovels'] },
  { key: 'mr-slider', name: 'Mr. Slider', aliases: ['Mr Slider'], relationship: 'in_house', families: ['furniture sliders', 'floor protection'] },
  { key: 'truconnect', name: 'TruConnect', aliases: ['Tru Connect'], relationship: 'in_house', families: ['extension cords', 'wall taps', 'switches', 'night lights'] },
  { key: 'truhome', name: 'TruHome', aliases: ['Tru Home'], relationship: 'in_house', families: ['hardware', 'plumbing'] },
  { key: 'comfort-zone', name: 'Comfort Zone', aliases: ['ComfortZone'], relationship: 'in_house', families: ['heaters', 'fans', 'air conditioners'], officialDomains: ['comfortzoneproducts.com'] },
  { key: 'road-home', name: 'Road & Home', aliases: ['Road and Home'], relationship: 'in_house', families: ['RV and mobile home repair parts', 'hardware', 'plumbing', 'electrical', 'HVAC'], officialDomains: ['roadandhome.com'] },
  { key: 'simoniz', name: 'Simoniz', aliases: [], relationship: 'licensed', families: ['automotive cleaning and protection'], officialDomains: ['simoniz.com'] },
  { key: 'black-decker', name: 'BLACK+DECKER', aliases: ['Black & Decker', 'Black and Decker', 'Black Decker'], relationship: 'licensed', families: ['paint', 'spray paint', 'heated bedding'], officialDomains: ['blackanddecker.com'] },
  { key: 'vp-racing', name: 'VP Racing', aliases: ['VP Racing Fuels'], relationship: 'licensed', families: ['automotive accessories'], officialDomains: ['vpracingfuels.com'] },
  { key: 'pennzoil', name: 'Pennzoil', aliases: [], relationship: 'licensed', families: ['automotive care'], officialDomains: ['pennzoil.com'] },
  { key: 'quaker-state', name: 'Quaker State', aliases: ['QuakerState'], relationship: 'licensed', families: ['automotive care'], officialDomains: ['quakerstate.com'] },
  { key: 'weatherbeater', name: 'Weatherbeater', aliases: ['Weather Beater'], relationship: 'licensed', families: ['exterior paint', 'stains'] },
  { key: 'scotts', name: 'Scotts', aliases: ["Scott's"], relationship: 'licensed', families: [], officialDomains: ['scottsmiraclegro.com', 'scotts.com'] },
  { key: 'miracle-gro', name: 'Miracle-Gro', aliases: ['Miracle Gro', 'MiracleGro'], relationship: 'licensed', families: [], officialDomains: ['scottsmiraclegro.com', 'miraclegro.com'] }
].map(brand => Object.freeze({ ...brand, sourceUrl: PORTFOLIO_SOURCE_URL })));

const manufacturerAliases = new Map(PRODUCT_PORTFOLIO.flatMap(brand => [brand.key, brand.name, ...brand.aliases]
  .map(alias => [alias.toLowerCase().replace(/[^a-z0-9]/g, ''), brand.key])));

export function canonicalManufacturer(value) {
  const normalized = String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return manufacturerAliases.get(normalized) || normalized;
}
