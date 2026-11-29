/**
 * Hot reload decision (by file type) and the client script injected into the browser.
 * - assets/*.css            → only the matching <link>'s href changes, with ?v=<rev>
 * - sections/<type>.liquid  → [data-crafter-section-type="<type>"] sections are re-rendered via ?sections=
 * - layout, snippets, templates, JSON (incl. section groups), locales, config, other assets and deletions → full reload
 */

export type ChangeKind = 'write' | 'delete';

export interface FileChange {
    path: string;
    kind: ChangeKind;
}

export interface ReloadDecision {
    full: boolean;
    css: string[];
    sections: string[];
}

export function decideReload(changes: FileChange[]): ReloadDecision {
    const css = new Set<string>();
    const sections = new Set<string>();
    let full = false;
    for (const c of changes) {
        if (c.kind === 'delete') {
            full = true;
            continue;
        }
        const cssMatch = /^assets\/[^/]+\.css$/.exec(c.path);
        if (cssMatch) {
            css.add(c.path);
            continue;
        }
        const sectionMatch = /^sections\/([^/]+)\.liquid$/.exec(c.path);
        if (sectionMatch) {
            sections.add(sectionMatch[1]);
            continue;
        }
        full = true;
    }
    if (full) return { full: true, css: [], sections: [] };
    return { full: false, css: [...css].sort(), sections: [...sections].sort() };
}

export type HotReloadMessage =
    | { type: 'reload'; rev: number }
    | { type: 'update'; rev: number; css: string[]; sections: string[] }
    | { type: 'error'; message: string }
    | { type: 'clear-error' };

export function reloadMessage(decision: ReloadDecision, rev: number): HotReloadMessage | null {
    if (decision.full) return { type: 'reload', rev };
    if (decision.css.length === 0 && decision.sections.length === 0) return null;
    return { type: 'update', rev, css: decision.css, sections: decision.sections };
}

export const HOT_RELOAD_SCRIPT_PATH = '/__crafter/hot-reload.js';
export const HOT_RELOAD_WS_PATH = '/__crafter/ws';

/** Browser side (ES2017, no dependencies). Served by the proxy from its own origin (compatible with CSP 'self'). */
export const HOT_RELOAD_CLIENT = `(function () {
  if (window.__crafterHotReload) return;
  window.__crafterHotReload = true;
  var MAX_SECTIONS = 10;
  function reload() { window.location.reload(); }
  function baseName(p) { return p.split('/').pop(); }
  function swapCss(files, rev) {
    var links = Array.prototype.slice.call(document.querySelectorAll('link[rel~="stylesheet"][href]'));
    var matched = 0;
    files.forEach(function (file) {
      var name = baseName(file);
      links.forEach(function (link) {
        var url;
        try { url = new URL(link.href, window.location.href); } catch (e) { return; }
        if (url.pathname.split('/').pop() !== name) return;
        matched++;
        url.searchParams.set('v', String(rev));
        var next = link.cloneNode();
        next.href = url.toString();
        next.onload = function () { link.remove(); };
        next.onerror = function () { link.remove(); };
        link.parentNode.insertBefore(next, link.nextSibling);
      });
    });
    return matched > 0;
  }
  function sectionKey(el) {
    var id = el.getAttribute('data-crafter-section-id');
    var group = el.getAttribute('data-crafter-section-group');
    return id ? (group ? group + ':' + id : id) : null;
  }
  function renderSections(types) {
    var els = Array.prototype.slice.call(document.querySelectorAll('[data-crafter-section-type]')).filter(function (el) {
      return types.indexOf(el.getAttribute('data-crafter-section-type')) !== -1;
    });
    var byKey = {};
    els.forEach(function (el) { var k = sectionKey(el); if (k) byKey[k] = el; });
    var keys = Object.keys(byKey);
    if (keys.length === 0) return Promise.resolve(false);
    var batches = [];
    for (var i = 0; i < keys.length; i += MAX_SECTIONS) batches.push(keys.slice(i, i + MAX_SECTIONS));
    return Promise.all(batches.map(function (batch) {
      var url = new URL(window.location.href);
      url.searchParams.set('sections', batch.join(','));
      return fetch(url.toString(), { headers: { Accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store' }).then(function (res) {
        if (!res.ok) throw new Error('sections ' + res.status);
        if (Number(res.headers.get('x-crafter-dev-errors') || 0) > 0) throw new Error('render errors');
        return res.json();
      }).then(function (data) {
        batch.forEach(function (key) {
          var html = data[key];
          if (typeof html !== 'string') throw new Error('missing ' + key);
          var tpl = document.createElement('template');
          tpl.innerHTML = html.trim();
          var node = tpl.content.firstElementChild;
          if (!node) throw new Error('empty ' + key);
          byKey[key].replaceWith(node);
        });
      });
    })).then(function () { return true; });
  }
  var overlay;
  function showError(message) {
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'crafter-cli-error-overlay';
      overlay.setAttribute('role', 'alert');
      overlay.style.cssText = 'position:fixed;inset:auto 16px 16px 16px;max-height:45vh;overflow:auto;z-index:2147483647;background:#111827;color:#f8fafc;border:1px solid #ef4444;border-radius:12px;padding:16px 18px;font:12px/1.5 ui-monospace,Menlo,monospace;white-space:pre-wrap';
      document.body.appendChild(overlay);
    }
    overlay.textContent = 'Crafter CLI: ' + message;
  }
  function clearError() { if (overlay) { overlay.remove(); overlay = null; } }
  function connect() {
    var proto = window.location.protocol === 'https:' ? 'wss://' : 'ws://';
    var ws = new WebSocket(proto + window.location.host + '${HOT_RELOAD_WS_PATH}');
    ws.onmessage = function (event) {
      var msg;
      try { msg = JSON.parse(event.data); } catch (e) { return; }
      if (msg.type === 'reload') return reload();
      if (msg.type === 'error') return showError(msg.message);
      if (msg.type === 'clear-error') return clearError();
      if (msg.type === 'update') {
        clearError();
        var cssOk = msg.css.length === 0 || swapCss(msg.css, msg.rev);
        if (!cssOk) return reload();
        if (msg.sections.length === 0) return;
        renderSections(msg.sections).then(function (ok) { if (!ok) reload(); }).catch(reload);
      }
    };
    ws.onclose = function () { setTimeout(connect, 1000); };
  }
  connect();
})();
`;

/** Injects the client script into HTML (before </body>, or at the end if missing) */
export function injectHotReload(html: string): string {
    const tag = `<script src="${HOT_RELOAD_SCRIPT_PATH}" defer></script>`;
    const index = html.lastIndexOf('</body>');
    return index === -1 ? html + tag : html.slice(0, index) + tag + html.slice(index);
}
