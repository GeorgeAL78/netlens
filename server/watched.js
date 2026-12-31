// The watched sites themselves (UU-C-135), apart from watchlist.js so that classify.js can use the
// list too. Registrable domains only; "www." and the bare name are both looked up.
export const ADULT = "Adult";

export const WATCH = {
  [ADULT]: [
    "pornhub.com", "phncdn.com", "youporn.com", "redtube.com", "tube8.com", "brazzers.com",
    "xvideos.com", "xvideos-cdn.com", "xnxx.com", "xnxx-cdn.com", "xhamster.com", "xhcdn.com",
    "chaturbate.com", "highwebmedia.com", "stripchat.com", "bongacams.com", "cam4.com",
    "livejasmin.com", "myfreecams.com", "onlyfans.com", "fansly.com", "spankbang.com",
    "eporner.com", "beeg.com", "txxx.com", "hqporner.com", "motherless.com", "porn.com",
    "youjizz.com", "tnaflix.com", "fapello.com", "erome.com", "thisvid.com", "rule34.xxx",
    "e-hentai.org", "nhentai.net", "hanime.tv",
  ],
};

export const watchedDomains = new Map(Object.entries(WATCH).flatMap(([cat, list]) => list.map((d) => [d, cat])));
