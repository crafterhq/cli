# Changelog

All notable changes to this theme. Versions follow [semantic versioning](https://semver.org); a published version
never changes. The version in `config/settings_schema.json` → `theme_version` matches the latest entry.

## 3.0.3 (2026-12-09)

- Crates (random-reward products) are now sold by card as well as with store credits: the badge reads "Sandık: ödüller oyun içi eşyadır, nakde çevrilmez · 18+" on product cards and the product page, and the buy button reads "Sepete ekle" for them. No design change.

## 3.0.2 (2026-12-08)

- Sign-in and register pages show a button for every sign-in provider the store enabled (Microsoft, Steam, Discord, Roblox, Cfx, Hytale); the always-on Discord button is gone. With a provider-only login mode the classic form is hidden.
- No more sample content on live stores: the default server IP (mc.hypixel.net) is empty, and posts without an image show a neutral block instead of a stock photo; the sample author and excerpt texts are gone.
- Nebula: the sign-in page fills the full width (no gap on the right).

## 3.0.1 (2026-12-07)

- Credits-only products (random-reward products sold with store credits only) show a small "Yalnızca kredi ile" badge on product cards and the product page; the buy button reads "Krediyle al" for them. No design change.

## 3.0.0 (2026-12-07)

- Section and block architecture: home slider and content blocks, header group (announcement bar, navigation, page banner, promo bar), footer group, store, server, category, product and cart pages are now real v2 sections with blocks, editable in the theme editor.
- No design change: every new section setting falls back to the existing global setting, and the default templates reproduce the previous pages exactly, so existing stores need no migration. Blocks (navigation links, slides, promo texts, footer links, home cards) override the global arrays only once a store adds them.
- Outer page containers moved from the page sections into the layout so the markup and spacing stay identical.

## 2.1.2 (2026-12-07)

- Text only, no design change: buyer-facing "Bakiye Yükle" / "Kredi Yükle" labels now read "Kredi Satın Al", and related sentences say credits are bought, not loaded. Buyers buy fixed credit packs in this store; credits are valid only in this store and cannot be converted to cash or transferred.

## 2.1.0 (2026-12-06)

- Rebuilt from the theme's own 1.x markup, CSS, scripts, fonts and images on theme engine v2. The design, layout, class names, animations and responsive behaviour are unchanged.
- 1.x templates became v2 JSON templates and sections; the navbar and footer are section groups. Global settings keep their 1.x keys, so stores migrate 1:1.
- Language and currency selectors in the header, in the theme's own dropdown style.
- The cart uses the Crafter SDK and checkout goes through CrafterPayments.
- New pages without a 1.x equivalent (account orders, order detail, order result, search) use the theme's own palette.
