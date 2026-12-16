-- Polite polling (ticket #198): the feed's last `ttl`, in minutes, so a `304`
-- (which carries no body) keeps the interval the feed asked for.
ALTER TABLE feed_subscriptions ADD COLUMN ttl_minutes INTEGER;
