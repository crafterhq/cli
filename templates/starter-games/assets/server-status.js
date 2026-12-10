/*
 * Live server status (sections/server-status.liquid, sections/server-list.liquid): refreshes the numbers every
 * 30 seconds from the store's own endpoint (data-endpoint). The browser never contacts a game server or a third
 * party: Crafter queries the server on its backend and caches the answer. Writes no text of its own: labels come from
 * data-label-* attributes that Liquid fills from locales/. Pauses while the tab is hidden; safe to load twice.
 */
(function () {
  'use strict';
  if (window.__crafterServerStatus) return;
  window.__crafterServerStatus = true;

  var INTERVAL_MS = 30000;
  var timer = null;
  var pending = false;

  function roots() {
    return document.querySelectorAll('[data-server-status]');
  }

  function setText(el, value) {
    if (el && el.textContent !== value) el.textContent = value;
  }

  function row(item, name, value) {
    var wrapper = item.querySelector('[data-ss-row="' + name + '"]');
    if (!wrapper) return;
    var show = value !== null && value !== undefined && value !== '';
    // The section decides per setting whether a row exists at all (show_players ...): only rows it rendered visible
    // or hid for lack of data are toggled here, and a row the owner switched off keeps data-ss-off.
    if (wrapper.hasAttribute('data-ss-off')) return;
    wrapper.hidden = !show;
    setText(wrapper.querySelector('[data-ss="' + name + '"]'), show ? String(value) : '');
  }

  function apply(root, live, labels) {
    var items = root.querySelectorAll('[data-server-id]');
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var entry = live[item.getAttribute('data-server-id')];
      if (!entry) continue; // status not shown publicly, or not in the answer: keep the server-rendered state
      var state = entry.status || 'unknown';
      item.setAttribute('data-state', state);
      if (state === 'unknown') item.setAttribute('aria-busy', 'true'); else item.removeAttribute('aria-busy');
      setText(item.querySelector('[data-ss="state-label"]'), labels[state] || labels.checking);

      var players = entry.players;
      if (players !== null && players !== undefined && entry.maxPlayers !== null && entry.maxPlayers !== undefined &&
          !item.hasAttribute('data-ss-no-max')) {
        players = players + ' / ' + entry.maxPlayers;
      }
      row(item, 'players', players);
      row(item, 'map', entry.map);
      row(item, 'version', entry.version);

      var hint = item.querySelector('[data-ss="hint"]');
      if (hint) hint.hidden = state !== 'offline';
      var join = item.querySelector('[data-ss="join"]');
      if (join) {
        if (entry.joinUrl) join.setAttribute('href', entry.joinUrl);
        join.hidden = !entry.joinUrl;
      }
      var copy = item.querySelector('[data-ss="copy"]');
      if (copy) {
        if (entry.copyText) copy.setAttribute('data-copy', entry.copyText);
        copy.hidden = !entry.copyText;
      }
    }
  }

  function refresh() {
    var all = roots();
    if (!all.length || pending || document.hidden) return;
    pending = true;
    var endpoint = all[0].getAttribute('data-endpoint');
    fetch(endpoint, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (response) { return response.ok ? response.json() : null; })
      .then(function (body) {
        if (!body || !Array.isArray(body.servers)) return;
        var live = {};
        body.servers.forEach(function (server) { if (server && server.id && server.live) live[server.id] = server.live; });
        for (var i = 0; i < all.length; i++) {
          var root = all[i];
          apply(root, live, {
            online: root.getAttribute('data-label-online'),
            offline: root.getAttribute('data-label-offline'),
            stale: root.getAttribute('data-label-stale'),
            checking: root.getAttribute('data-label-checking')
          });
        }
      })
      .catch(function () { /* keep the last shown values */ })
      .then(function () { pending = false; });
  }

  function start() {
    if (timer) return;
    refresh();
    timer = setInterval(refresh, INTERVAL_MS);
  }

  document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
