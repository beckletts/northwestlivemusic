-- Music and video links shown as players on member profiles (JSON list of {url, title, thumb}).
ALTER TABLE users ADD COLUMN IF NOT EXISTS music_links TEXT NOT NULL DEFAULT '[]';
