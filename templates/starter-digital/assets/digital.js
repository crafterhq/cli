/*
 * Digital products starter: on-demand download links for /licenses (sections/main-licenses.liquid).
 * Download URLs are short-lived and only made when the customer clicks, through the Crafter SDK that the storefront
 * adds to every page (window.Crafter): Crafter.licenses.download(id) for the current version, Crafter.http for an
 * older one (?fileId=). Writes no text of its own: the error message comes from the server or a data-* attribute.
 */
(function () {
  'use strict';
  if (window.__crafterDigitalStarter) return;
  window.__crafterDigitalStarter = true;

  function withSdk(fn) {
    var crafter = window.Crafter;
    if (crafter && typeof crafter === 'object') return fn(crafter);
    document.addEventListener('crafter:ready', function () {
      if (window.Crafter) fn(window.Crafter);
    }, { once: true });
  }

  function showError(box, error) {
    var el = box && box.querySelector('[data-licenses-message]');
    if (!el) return;
    el.textContent = (error && error.message) || box.getAttribute('data-error') || '';
    el.hidden = !el.textContent;
  }

  function download(button) {
    var box = button.closest('[data-licenses]');
    var licenseId = button.getAttribute('data-license-download');
    var fileId = button.getAttribute('data-file-id');
    button.disabled = true;
    withSdk(function (crafter) {
      var request = fileId
        ? crafter.http.get('/marketplace/licenses/' + encodeURIComponent(licenseId) + '/download', { params: { fileId: fileId } })
        : crafter.licenses.download(licenseId);
      request.then(function (result) {
        var url = result && (result.url || (result.data && result.data.url));
        if (!url) throw result;
        window.location.assign(url);
      }).catch(function (error) {
        showError(box, error);
      }).then(function () {
        button.disabled = false;
      });
    });
  }

  document.addEventListener('click', function (event) {
    var target = event.target.closest('button[data-license-download]');
    if (target) download(target);
  });
})();
