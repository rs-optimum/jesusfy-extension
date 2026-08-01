// Jesusfy — built-in adult-site shield. All matching happens locally on-device.
// Domains match exactly or as a parent domain (foo.example.com matches example.com).
const JESUSFY_ADULT_DOMAINS = [
  'pornhub.com', 'pornhubpremium.com', 'xvideos.com', 'xnxx.com', 'xhamster.com',
  'xhamsterlive.com', 'redtube.com', 'youporn.com', 'spankbang.com', 'eporner.com',
  'beeg.com', 'tnaflix.com', 'youjizz.com', 'motherless.com', 'hqporner.com',
  'porntrex.com', 'pornhat.com', 'pornone.com', 'porn.com', 'xxx.com',
  'chaturbate.com', 'stripchat.com', 'livejasmin.com', 'bongacams.com',
  'myfreecams.com', 'cam4.com', 'camsoda.com', 'onlyfans.com', 'fansly.com',
  'rule34.xxx', 'nhentai.net', 'e621.net', 'f95zone.to', 'erome.com',
  'fapello.com', 'brazzers.com', 'bangbros.com', 'realitykings.com',
  'naughtyamerica.com', 'digitalplayground.com', 'pornpics.com', 'sex.com',
  'redgifs.com', 'literotica.com'
];

// Hostname substrings that mark a site as adult.
const JESUSFY_ADULT_KEYWORDS = [
  'porn', 'xvideo', 'xnxx', 'xhamster', 'hentai', 'rule34', 'chaturbate',
  'stripchat', 'livejasmin', 'onlyfans', 'fansly', 'spankbang', 'eporner',
  'brazzers', 'bangbros', 'redtube', 'youporn', 'camgirl', 'nsfw', 'xxx'
];

function jesusfyIsAdultHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^www\./, '');
  if (!host) return false;
  for (const d of JESUSFY_ADULT_DOMAINS) {
    if (host === d || host.endsWith('.' + d)) return true;
  }
  for (const k of JESUSFY_ADULT_KEYWORDS) {
    if (host.includes(k)) return true;
  }
  return false;
}
