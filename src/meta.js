'use strict';

/** Link-preview details (og:/twitter: tags and JSON-LD) for detail pages. See views/partials/head.ejs. */

const { formatDate, formatPrice } = require('./helpers');
const { imageUrl, coverOf } = require('./uploads');
const { ACCOUNT_TYPES, LISTING_KINDS, BOARD_KINDS } = require('./constants');

const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();
function excerpt(s, n = 160) {
  const t = squash(s);
  return t.length > n ? `${t.slice(0, n - 1).replace(/\s+\S*$/, '')}…` : t;
}
const join = (...parts) => parts.map(squash).filter(Boolean).join(' · ');
const absolute = (site, url) => (!url ? '' : /^https?:\/\//.test(url) ? url : `${site}${url}`);

function gigMeta(gig, site) {
  const when = `${formatDate(gig.gig_date)}${gig.start_time ? `, ${gig.start_time}` : ''}`;
  const image = absolute(site, imageUrl(gig.poster_key));
  const startDate = gig.start_time ? `${gig.gig_date}T${gig.start_time}:00` : gig.gig_date;
  return {
    type: 'website',
    description: [join(when, `${gig.venue_name}, ${gig.town}`, gig.price), excerpt(gig.lineup && gig.lineup !== gig.title ? gig.lineup : gig.description, 120)]
      .filter(Boolean).join('. '),
    image,
    imageAlt: `Poster for ${gig.title}`,
    // Lets Google show the gig as an event in search results.
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'MusicEvent',
      name: gig.title,
      startDate,
      eventStatus: 'https://schema.org/EventScheduled',
      eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
      location: {
        '@type': 'Place',
        name: gig.venue_name,
        address: { '@type': 'PostalAddress', addressLocality: gig.town, addressRegion: 'North West England', addressCountry: 'GB' },
      },
      ...(gig.lineup ? { performer: gig.lineup.split(/,|\+|&|\bwith\b|\//i).map(squash).filter(Boolean).slice(0, 8).map((name) => ({ '@type': 'MusicGroup', name })) } : {}),
      ...(gig.description ? { description: excerpt(gig.description, 300) } : {}),
      ...(image ? { image: [image] } : {}),
      ...(gig.ticket_url ? { offers: { '@type': 'Offer', url: gig.ticket_url, availability: 'https://schema.org/InStock' } } : {}),
      url: `${site}/gigs/${gig.id}`,
    },
  };
}

function listingMeta(item, site) {
  const price = item.price_pence !== null ? formatPrice(item.price_pence) : '';
  return {
    type: 'product',
    description: [join(item.status === 'sold' ? 'Sold' : LISTING_KINDS[item.kind], price, item.condition, item.town), excerpt(item.description, 130)]
      .filter(Boolean).join('. '),
    image: absolute(site, coverOf(item)),
    imageAlt: item.title,
  };
}

function profileMeta(member, site) {
  return {
    type: 'profile',
    description: [join(ACCOUNT_TYPES[member.account_type], member.town, member.genres), excerpt(member.bio, 130)].filter(Boolean).join('. '),
    image: absolute(site, imageUrl(member.avatar_key)),
    imageAlt: member.display_name,
  };
}

function boardMeta(post) {
  return { type: 'article', description: [join(BOARD_KINDS[post.kind], post.town, post.genres), excerpt(post.body, 140)].filter(Boolean).join('. ') };
}

function threadMeta(thread, firstPost) {
  return { type: 'article', description: join(`Forum · ${thread.category}`, firstPost ? excerpt(firstPost.body, 150) : '') };
}

module.exports = { gigMeta, listingMeta, profileMeta, boardMeta, threadMeta, excerpt };
