#!/bin/sh
# Spike 0009: fetches the real feeds into fixtures/real (gitignored: other people's content).
# A generic User-Agent, nothing that names us. Run from spikes/feeds/local.
set -eu
mkdir -p fixtures/real
UA="feed-parse-spike/0.1"
while read -r name url; do
  curl -sS -L -A "$UA" --max-time 30 -o "fixtures/real/$name" -w "$name %{http_code} %{size_download} %{content_type}\n" "$url"
done <<'LIST'
wordpress-rss.xml https://wordpress.org/news/feed/
rust-atom.xml https://blog.rust-lang.org/feed.xml
jvns-atom.xml https://jvns.ca/atom.xml
tbray-atom.xml https://www.tbray.org/ongoing/ongoing.atom
xkcd-rss.xml https://xkcd.com/rss.xml
jsonfeed-org.json https://www.jsonfeed.org/feed.json
daringfireball.json https://daringfireball.net/feeds/json
LIST
