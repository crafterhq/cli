# Changelog

All notable changes to this theme. Versions follow [semantic versioning](https://semver.org); a published version
never changes. The version in `config/settings_schema.json` → `theme_version` matches the latest entry.

## Unreleased

## 1.2.2 (2026-12-07)

- Inherits the starter-v2 change: credits-only products show a "Credits only" badge on product cards and the product page (`product.random_reward_credits_only`); the buy button reads "Buy with credits" for them.

## 1.2.1 (2026-12-07)

- Text only, no design change: the account page button reads "Buy credits" (translated in all 20 locales) instead of "Top up balance"; credits are bought as fixed packs in the store.

## 1.2.0 (2026-12-05)

- Live server status: a new `server-status` section you can add to any page (one server, servers picked with blocks, or all servers) with card, list and compact banner layouts, players / maximum / map / version rows, join and copy-address buttons, an accent from the design tokens and loading, offline and last-known states. The server list cards show the status too (`show_live_status`). Crafter queries the game server on its own backend and caches the answer, so visitors' browsers never contact a game server or a third party; `assets/server-status.js` refreshes the numbers every 30 seconds from the store's own endpoint. Servers expose `status`, `players`, `max_players`, `map`, `version`, `motd`, `ping`, `join_url`, `copy_text` and `show_status`. Translated in all 20 languages.

- Staff applications: `/applications` lists the open application forms and the buyer's own applications (with status and team notes); `/applications/<form>` is the form (text, number, email, phone, date, checkbox). Needs the `staff_applications` plan feature; the menu link hides itself when the plan has it off. Translated in all 20 languages.
- Forum: signed-in buyers can start a topic (`/forum/new`) and reply to topics; locked topics show a note and a store with moderation tells the buyer the topic waits for approval.
- Product page: a new "Product details" block (subscription period, duration, gift card amount, gifting, verified Minecraft account, download file, license key and activations, download limit); subscription products show the billing period after the price; the gallery thumbnails switch the main image.
- Account: "Subscriptions" link (when the store plan has recurring products) and a "Redeem a code" form.
- Menu links to the forum, support and applications hide themselves while the plan has the feature off (`data-crafter-feature`).
- The "Color mode" setting now defaults to Light (it was Auto, which followed the visitor's dark OS setting); visitors can still switch with the theme toggle and stores can pick Auto or Dark.

## 1.1.0 (2026-12-04)

- Policies (#842): `/legal` lists the store's published policies and, while Crafter is the seller, Crafter's own documents as a separate group; `/legal/<type-or-slug>` shows one policy (Markdown, printed with the new `markdown` filter). The footer links the policies automatically through the `policies` object. The old `/legal/rules`, `/legal/privacy_policy` and `/legal/terms_of_service` addresses keep working. Translated in all 20 languages.
- Legal pages (#834): `/legal`, `/legal/rules`, `/legal/privacy_policy` and `/legal/terms_of_service` show the rules, privacy policy and terms written in the panel (`main-legal` section, `templates/legal.json`); the cookie banner link no longer ends in a 404. Translated in all 20 languages.
- Header "Punishments" link is off by default and the footer no longer links it: the page is served by the Punishments app, so it only works once that app is installed (turn the header link on in the theme editor then) (#834).
- Live product price (#689): the product page price updates as the buyer picks options with price differences
  (discounted, sale and "Upgrade for X" prices included), with a "+X for selected options" line and a screen reader
  announcement. Translated in all 20 languages.
- Product variables (#689): the product page asks for the values the store owner defined (player name, region,
  add-ons: text, number, dropdown with price differences, checkbox) and adds them to the cart line; the cart shows the
  chosen values and any problem. Products with variables link to their page from cards. Translated in all 20 languages.
- Community sections (#691): `community-goal` (goal progress bar with percent, "X of Y" and reached state),
  `top-donators` (rank list) and `recent-payments` (name, items, relative time), with "Anonymous" for hidden names,
  amounts only when the store shares them, list size and empty states. Added to the home page and hidden while there is nothing to show. "Community privacy" link on the
  account page (`customer.community_settings_url`). Translated in all 20 languages.
- Tier upgrades (#688): "Upgrade for X" prices for buyers who own a lower tier, a disabled button when a higher
  tier is owned, a tier ladder on the product page (`product.tier_group`) and "Upgrade from <tier>" on cart lines.
  Translated in all 20 languages.
- Account order history (#695): `/account/orders` and `/account/orders/<id>` templates (`main-account-orders`,
  `main-account-order`) listing the buyer's orders with status, per-item delivery, totals in the currency paid,
  refund and subscription markers, and receipt/invoice links when available. "Orders" link on the account page.
  Translated in all 20 languages.
- Account page: "Download your data" link to the GDPR data export page (`/profile/data-export`), shown only when the
  storefront provides `customer.data_export_url`. Translated in all 20 languages (`account.data_export`).

## 1.0.0

- First release on the shared Crafter starter core (theme v2).
- Home page: hero, server list with copyable addresses and player totals, ranks and cosmetics tiers, statistics,
  announcements, Discord block and FAQ.
- Player sign-in: Microsoft (Minecraft Java and Bedrock), Steam and the other enabled providers; verified Minecraft
  account card on the profile.
- Chest (use items in-game), vote sites with reward claim, public punishments list with type filters, forum.
- Cart, hosted checkout redirect and order result page with test-mode badge.
- 20 languages, customer currencies, light and dark mode.
