'use strict';

const TOWNS = [
  'Manchester', 'Salford', 'Stockport', 'Oldham', 'Rochdale', 'Bury', 'Bolton', 'Wigan',
  'Liverpool', 'Wirral', 'St Helens', 'Southport', 'Warrington', 'Chester', 'Crewe', 'Macclesfield',
  'Preston', 'Blackpool', 'Lancaster', 'Blackburn', 'Burnley', 'Rawtenstall', 'Crawshawbooth', 'Carlisle', 'Kendal', 'Barrow-in-Furness',
  'Other',
];

const ACCOUNT_TYPES = {
  artist: 'Band / Artist',
  dj: 'DJ',
  venue: 'Venue',
  promoter: 'Promoter',
  fan: 'Fan / Musician',
};

const BOARD_KINDS = {
  'acts-wanted': 'Acts wanted',
  'dj-wanted': 'DJ wanted',
  'gig-wanted': 'Looking for gigs',
  'member-wanted': 'Band member wanted',
  services: 'Services offered',
};

const LISTING_KINDS = {
  sale: 'For sale',
  wanted: 'Wanted',
  swap: 'Swap',
};

const LISTING_CATEGORIES = [
  'Guitars', 'Basses', 'Amps & Cabs', 'Pedals & Effects', 'Drums & Percussion', 'Keys & Synths',
  'PA & Live Sound', 'Recording & Studio', 'DJ Equipment', 'Lighting', 'Accessories', 'Other',
];

const CONDITIONS = ['New', 'Like new', 'Good', 'Fair', 'Needs work'];

module.exports = { TOWNS, ACCOUNT_TYPES, BOARD_KINDS, LISTING_KINDS, LISTING_CATEGORIES, CONDITIONS };
