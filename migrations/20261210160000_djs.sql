-- DJs: a new account type and a "DJ wanted" post type on the connect board.

ALTER TABLE users DROP CONSTRAINT users_account_type_check;
ALTER TABLE users ADD CONSTRAINT users_account_type_check
  CHECK (account_type IN ('artist','dj','venue','promoter','fan'));

ALTER TABLE board_posts DROP CONSTRAINT board_posts_kind_check;
ALTER TABLE board_posts ADD CONSTRAINT board_posts_kind_check
  CHECK (kind IN ('acts-wanted','dj-wanted','gig-wanted','member-wanted','services'));
