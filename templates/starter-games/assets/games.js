/*
 * Game server starter: chest, vote and Minecraft account actions.
 * Uses the Crafter SDK that the storefront adds to every page (window.Crafter, see theme.js); waits for crafter:ready
 * when the SDK is not loaded yet. Writes no text of its own: messages come from the server or from data-* attributes
 * that the sections fill from locales/.
 * Loaded by the sections that need it (main-chest, main-vote, player-account); safe to load more than once.
 */
(function () {
  'use strict';
  if (window.__crafterGamesStarter) return;
  window.__crafterGamesStarter = true;

  function withSdk(fn) {
    var crafter = window.Crafter;
    if (crafter && typeof crafter === 'object') return fn(crafter);
    document.addEventListener('crafter:ready', function () {
      if (window.Crafter) fn(window.Crafter);
    }, { once: true });
  }

  function show(box, selector, text, tone) {
    var el = box && box.querySelector(selector);
    if (!el) return;
    el.textContent = text || '';
    el.className = 'form__message' + (tone ? ' form__message--' + tone : '');
    el.hidden = !text;
  }

  function serverMessage(error, fallback) {
    return (error && (error.message || (error.details && error.details.message))) || fallback;
  }

  function useChestItem(button) {
    var box = button.closest('[data-chest]');
    var id = button.getAttribute('data-chest-use');
    button.disabled = true;
    withSdk(function (crafter) {
      crafter.chest.useItem(id).then(function (response) {
        var row = button.closest('[data-chest-item]');
        var badge = document.createElement('span');
        badge.className = 'badge badge--muted';
        badge.textContent = box.getAttribute('data-used');
        button.replaceWith(badge);
        if (row) row.setAttribute('data-used', '');
        show(box, '[data-chest-message]', (response && response.message) || box.getAttribute('data-success'), 'success');
      }).catch(function (error) {
        button.disabled = false;
        show(box, '[data-chest-message]', serverMessage(error, box.getAttribute('data-error')), 'error');
      });
    });
  }

  function claimVote(button) {
    var box = button.closest('[data-vote]');
    button.disabled = true;
    withSdk(function (crafter) {
      crafter.vote.vote(button.getAttribute('data-vote-claim')).then(function (response) {
        var ok = response && response.success !== false;
        show(box, '[data-vote-message]', (response && response.message) || box.getAttribute(ok ? 'data-success' : 'data-error'), ok ? 'success' : 'error');
      }).catch(function (error) {
        show(box, '[data-vote-message]', serverMessage(error, box.getAttribute('data-error')), 'error');
      }).then(function () {
        button.disabled = false;
      });
    });
  }

  function unlinkMicrosoft(button) {
    var box = button.closest('[data-player-account]');
    button.disabled = true;
    fetch('/api/storefront/v2/users/me/microsoft/unlink', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' }
    })
      .then(function (response) {
        return response.json().catch(function () { return {}; }).then(function (data) {
          if (!response.ok || data.success === false) throw data;
          window.location.reload();
        });
      })
      .catch(function (data) {
        button.disabled = false;
        show(box, '[data-player-message]', serverMessage(data, box.getAttribute('data-error')), 'error');
      });
  }

  document.addEventListener('click', function (event) {
    var target = event.target.closest('button');
    if (!target) return;
    if (target.hasAttribute('data-chest-use')) useChestItem(target);
    else if (target.hasAttribute('data-vote-claim')) claimVote(target);
    else if (target.hasAttribute('data-microsoft-unlink')) unlinkMicrosoft(target);
  });
})();
