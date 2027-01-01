/*
 * Where Tiun can take a buyer's payment, as ISO country codes. Buyers anywhere
 * else pay through Polar. Tiun adds countries over time and has no API for the
 * list, so it's kept in step by hand with
 * https://legal.tiun.io/end-customer-location (last checked 2026-12-30).
 */
const TIUN_COUNTRIES = new Set(
  [
    // Europe
    'AT BE BG CH CZ DE DK ES FI FR GB GR HR HU IE IS IT LI LT LU LV MC ME MT NL NO PL PT RO SE SK SM',
    // The Americas
    'AG AI AR CA FK GD GY JM KN LC PA PM PR SR TT US',
    // Asia and the Pacific
    'AS AU BN CK HK JP KI MH NZ PW TW',
    // Africa
    'MR SC ST SZ ZA',
  ].flatMap((codes) => codes.split(' ')),
)

/** Whether Tiun sells to buyers in this country. False when the country isn't known (Cloudflare says XX, or T1 for Tor). */
export const tiunSellsIn = (country: string | undefined) => country !== undefined && TIUN_COUNTRIES.has(country.toUpperCase())

export const tiunCountries = () => [...TIUN_COUNTRIES]
