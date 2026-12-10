'use strict';

/**
 * Music and video links on profiles (Spotify, SoundCloud, Mixcloud, YouTube, Apple Music, Bandcamp).
 *
 * Members paste an ordinary share link; we never accept embed code. The player address is
 * rebuilt from a strictly checked link every time the page is shown. Players are only loaded
 * when someone presses play (see public/js/app.js), so viewing a profile doesn't set
 * third-party cookies or slow the page down.
 */

const MAX_LINKS = 4;

const PROVIDERS = {
  spotify: 'Spotify',
  soundcloud: 'SoundCloud',
  mixcloud: 'Mixcloud',
  youtube: 'YouTube',
  apple: 'Apple Music',
  bandcamp: 'Bandcamp',
};

const SEG = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/; // a safe path segment

function parseUrl(raw) {
  try {
    const u = new URL(String(raw).trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (u.username || u.password || u.port) return null;
    return u;
  } catch {
    return null;
  }
}

/**
 * Recognises a music/video link. Returns
 *   { provider, label, url, embed, height, ratio }  (embed is '' for link-only entries such as Bandcamp)
 * or null when the link isn't from a supported site.
 */
function parseMusicLink(raw) {
  const u = parseUrl(raw);
  if (!u) return null;
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, '');
  const parts = u.pathname.split('/').filter(Boolean);
  const out = (provider, embed, extra = {}) => ({ provider, label: PROVIDERS[provider], url: u.toString(), embed, height: 0, ratio: '', ...extra });

  if (host === 'open.spotify.com') {
    const p = parts[0] && /^intl-[a-z-]+$/i.test(parts[0]) ? parts.slice(1) : parts;
    const [type, id] = p;
    if (!['track', 'album', 'playlist', 'artist', 'episode', 'show'].includes(type) || !/^[A-Za-z0-9]{10,40}$/.test(id || '')) return null;
    return out('spotify', `https://open.spotify.com/embed/${type}/${id}?theme=0`, {
      url: `https://open.spotify.com/${type}/${id}`,
      height: type === 'track' || type === 'episode' ? 152 : 352,
    });
  }

  if (host === 'youtube.com' || host === 'music.youtube.com' || host === 'youtu.be' || host === 'youtube-nocookie.com') {
    const idOk = (id) => /^[A-Za-z0-9_-]{11}$/.test(id || '');
    let id = null;
    if (host === 'youtu.be') id = parts[0];
    else if (parts[0] === 'watch') id = u.searchParams.get('v');
    else if (['shorts', 'live', 'embed'].includes(parts[0])) id = parts[1];
    if (idOk(id)) {
      return out('youtube', `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`, { url: `https://www.youtube.com/watch?v=${id}`, ratio: '16 / 9' });
    }
    const list = u.searchParams.get('list');
    if (parts[0] === 'playlist' && /^[A-Za-z0-9_-]{10,64}$/.test(list || '')) {
      return out('youtube', `https://www.youtube-nocookie.com/embed/videoseries?list=${list}&autoplay=1&rel=0`, {
        url: `https://www.youtube.com/playlist?list=${list}`, ratio: '16 / 9',
      });
    }
    // A channel can't be embedded: show it as a link.
    if (parts.length === 1 && /^@[A-Za-z0-9_.-]{2,100}$/.test(parts[0])) return out('youtube', '', { url: `https://www.youtube.com/${parts[0]}` });
    if (['channel', 'c', 'user'].includes(parts[0]) && SEG.test(parts[1] || '')) return out('youtube', '', { url: `https://www.youtube.com/${parts[0]}/${parts[1]}` });
    return null;
  }

  if (host === 'soundcloud.com') {
    if (!parts.length || parts.length > 3 || !parts.every((s) => SEG.test(s))) return null;
    if (['discover', 'search', 'you', 'stream', 'upload', 'pages'].includes(parts[0])) return null;
    if (parts.length === 3 && parts[1] !== 'sets') return null;
    const clean = `https://soundcloud.com/${parts.join('/')}`;
    const isTrack = parts.length === 2 && parts[1] !== 'sets';
    return out('soundcloud', `https://w.soundcloud.com/player/?url=${encodeURIComponent(clean)}&color=%23ff6b35&auto_play=true&visual=false&show_comments=false`, {
      url: clean, height: isTrack ? 166 : 300,
    });
  }

  if (host === 'mixcloud.com') {
    if (!parts.length || parts.length > 2 || !parts.every((s) => SEG.test(s))) return null;
    if (['discover', 'live', 'upload', 'select', 'tag', 'categories'].includes(parts[0])) return null;
    const feed = `/${parts.join('/')}/`;
    const clean = `https://www.mixcloud.com${feed}`;
    if (parts.length === 1) return out('mixcloud', '', { url: clean }); // a DJ's page: link only
    return out('mixcloud', `https://player-widget.mixcloud.com/widget/iframe/?hide_cover=1&autoplay=1&feed=${encodeURIComponent(feed)}`, { url: clean, height: 120 });
  }

  if (host === 'music.apple.com') {
    const [store, type, ...rest] = parts;
    if (!/^[a-z]{2}$/.test(store || '') || !['album', 'playlist', 'song', 'artist'].includes(type) || !rest.length || !rest.every((s) => SEG.test(s))) return null;
    const song = u.searchParams.get('i');
    const path = `${store}/${type}/${rest.join('/')}${song && /^\d+$/.test(song) ? `?i=${song}` : ''}`;
    if (type === 'artist') return out('apple', '', { url: `https://music.apple.com/${path}` });
    return out('apple', `https://embed.music.apple.com/${path}`, { url: `https://music.apple.com/${path}`, height: type === 'song' || song ? 175 : 450 });
  }

  if (host === 'bandcamp.com' || /^[a-z0-9-]{1,63}\.bandcamp\.com$/.test(host)) {
    // Bandcamp players need an internal album number that isn't in the link, so show a link.
    if (!parts.every((s) => SEG.test(s)) || parts.length > 2) return null;
    return out('bandcamp', '', { url: `https://${host}/${parts.join('/')}`.replace(/\/$/, '') });
  }

  return null;
}

/** Titles and cover art from each site's public oEmbed service, so cards look right. */
const OEMBED = {
  spotify: (url) => `https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`,
  youtube: (url) => `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`,
  soundcloud: (url) => `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(url)}`,
  mixcloud: (url) => `https://app.mixcloud.com/oembed/?format=json&url=${encodeURIComponent(url)}`,
};

async function fetchDetails(link) {
  const make = OEMBED[link.provider];
  if (!make || process.env.NODE_ENV === 'test') return { title: '', thumb: '' };
  try {
    const res = await fetch(make(link.url), { signal: AbortSignal.timeout(4000), headers: { Accept: 'application/json' } });
    if (!res.ok) return { title: '', thumb: '' };
    const data = await res.json();
    const title = String(data.title || '').replace(/\s+/g, ' ').trim().slice(0, 140);
    const thumb = /^https:\/\/[^\s"'<>]+$/.test(data.thumbnail_url || '') ? data.thumbnail_url.slice(0, 500) : '';
    return { title, thumb };
  } catch {
    return { title: '', thumb: '' };
  }
}

/**
 * Reads the music link fields from the account form.
 * Returns { links: [{ url, title, thumb }], errors }. Unchanged links keep their saved title.
 */
async function readMusicLinks(body, saved) {
  const previous = new Map(savedLinks(saved).map((l) => [l.url, l]));
  const raw = Array.from({ length: MAX_LINKS }, (_, i) => String(body[`music_${i + 1}`] || '').trim()).filter(Boolean);
  const errors = [];
  const seen = new Set();
  const parsed = [];
  for (const r of raw) {
    const link = parseMusicLink(r.length > 600 ? '' : r);
    if (!link) {
      errors.push(`"${r.slice(0, 80)}" isn't a link we can show. Use a share link from Spotify, SoundCloud, Mixcloud, YouTube, Apple Music or Bandcamp.`);
      continue;
    }
    if (seen.has(link.url)) continue;
    seen.add(link.url);
    parsed.push(link);
  }
  const links = await Promise.all(parsed.map(async (link) => {
    const old = previous.get(link.url);
    const details = old && (old.title || old.thumb) ? old : await fetchDetails(link);
    return { url: link.url, title: details.title || '', thumb: details.thumb || '' };
  }));
  return { links, errors };
}

/** Saved links (JSON in users.music_links), re-checked so only supported links are ever shown. */
function savedLinks(json) {
  let list = [];
  try {
    list = JSON.parse(json || '[]');
  } catch {
    list = [];
  }
  return (Array.isArray(list) ? list : []).map((l) => {
    const link = parseMusicLink(l && l.url);
    if (!link) return null;
    return {
      ...link,
      title: String(l.title || '').slice(0, 140),
      thumb: /^https:\/\/[^\s"'<>]+$/.test(l.thumb || '') ? l.thumb : '',
    };
  }).filter(Boolean).slice(0, MAX_LINKS);
}

module.exports = { parseMusicLink, readMusicLinks, savedLinks, MAX_LINKS, PROVIDERS };
