-- Same columns and types, so replaced in place (keeps grants; nothing to drop).
CREATE OR REPLACE VIEW "public"."item_watch_status" AS (
  select
    i.id as item_id,
    case
      when i.item_type <> 'film' then null
      else i.watched_before_logging or w.n > 0
    end as watched,
    w.n::int as disc_watch_count,
    w.last as last_disc_watch
  from items i
  cross join lateral (
    select count(*) as n, max(w.watched_on) as last
    from watches w
    where w.film_key = i.film_key
      and w.format_id in (select id from viewing_formats
        where case when i.format::text = 'Plex' then lower(name) = 'plex' else kind = 'disc' end)
  ) w
);