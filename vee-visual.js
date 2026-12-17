/**
 * VeeVisual: the live simulation box for DeepSeek-built visuals.
 *
 * Haiku inserts a loading placeholder through request_visual and keeps teaching.
 * This module renders the placeholder immediately, polls the visual job, and
 * mounts the finished HTML inside a sandboxed iframe with a strict CSP. It never
 * injects generated HTML into the page itself.
 *
 *   VeeVisual.create({ visualId, kind, title, width, height, alt }, {
 *       fetchVisual(id) -> Promise<{ visual }>,
 *       retryVisual(id) -> Promise<{ visual }>,
 *       fallback(host, spec) // optional authored diagram/method fallback
 *   })
 */
(function (global) {
  'use strict';

  var CSP =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";
  var RESIZE_SCRIPT =
    '<script>(function(){function send(){try{var d=document.documentElement,b=document.body;var h=Math.max(d?d.scrollHeight:0,b?b.scrollHeight:0,b?b.offsetHeight:0);parent.postMessage({type:"vee-visual-height",height:h},"*");}catch(e){}}if(document.readyState==="complete")send();window.addEventListener("load",send);setTimeout(send,80);setTimeout(send,450);if(window.ResizeObserver&&document.documentElement){try{new ResizeObserver(send).observe(document.documentElement);}catch(e){}}})();<\/script>';

  var registry = new Set();

  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('message', function (event) {
      var data = event && event.data;
      if (!data || data.type !== 'vee-visual-height') return;
      var height = Number(data.height);
      if (!isFinite(height) || height <= 0) return;
      registry.forEach(function (entry) {
        if (entry.iframe.contentWindow === event.source) entry.applyHeight(height);
      });
    });
  }

  function clampWidth(value) {
    var n = Number(value);
    if (!isFinite(n)) n = 600;
    return Math.min(920, Math.max(280, Math.round(n / 10) * 10));
  }

  function clampHeight(value) {
    var n = Number(value);
    if (!isFinite(n)) n = 380;
    return Math.min(760, Math.max(200, Math.round(n / 10) * 10));
  }

  function h(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = String(text);
    return node;
  }

  /** Put CSP first in the head and add only our own height reporter. */
  function buildSrcdoc(html) {
    var doc = String(html || '');
    var meta = '<meta http-equiv="Content-Security-Policy" content="' + CSP + '">';
    if (/<head\b[^>]*>/i.test(doc)) {
      doc = doc.replace(/<head\b[^>]*>/i, function (m) {
        return m + meta;
      });
    } else if (/<html\b[^>]*>/i.test(doc)) {
      doc = doc.replace(/<html\b[^>]*>/i, function (m) {
        return m + '<head>' + meta + '</head>';
      });
    } else {
      doc = meta + doc;
    }
    var lower = doc.toLowerCase();
    var closeBody = lower.lastIndexOf('</body>');
    if (closeBody !== -1) {
      doc = doc.slice(0, closeBody) + RESIZE_SCRIPT + doc.slice(closeBody);
    } else {
      var closeHtml = lower.lastIndexOf('</html>');
      if (closeHtml !== -1) doc = doc.slice(0, closeHtml) + RESIZE_SCRIPT + doc.slice(closeHtml);
      else doc += RESIZE_SCRIPT;
    }
    return doc;
  }

  function create(specInput, opts) {
    var spec = Object.assign(
      { visualId: '', kind: 'interactive', title: 'Learning visual', width: 600, height: 380, alt: '' },
      specInput || {}
    );
    var options = opts || {};
    spec.width = clampWidth(spec.width);
    spec.height = clampHeight(spec.height);
    spec.title = String(spec.title || 'Learning visual').slice(0, 120);
    spec.alt = String(spec.alt || spec.title).slice(0, 300);

    var root = h('figure', 'vee-visual is-loading');
    root.setAttribute('data-visual-id', String(spec.visualId || ''));
    root.setAttribute('aria-busy', 'true');
    root.style.setProperty('--vee-visual-w', spec.width + 'px');
    root.style.setProperty('--vee-visual-h', spec.height + 'px');
    root.style.setProperty('--vee-visual-ready-h', spec.height + 'px');

    var frame = h('div', 'vee-visual-frame');
    frame.style.setProperty('--vee-visual-h', spec.height + 'px');
    root.appendChild(frame);

    var destroyed = false;
    var timer = null;
    var pollStarted = 0;
    var failures = 0;
    var busy = false;
    var iframe = null;
    var regEntry = null;

    function cleanupIframe() {
      if (regEntry) {
        registry.delete(regEntry);
        regEntry = null;
      }
      iframe = null;
    }

    function stop() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      cleanupIframe();
    }

    function destroy() {
      destroyed = true;
      stop();
      root._veeVisualDestroy = null;
    }
    root._veeVisualDestroy = destroy;

    function alive() {
      if (destroyed) return false;
      if (root.isConnected) return true;
      // The log can prune an old entry before its poll fires.
      stop();
      return false;
    }

    function renderLoading(note) {
      cleanupIframe();
      root.classList.remove('is-ready', 'is-error', 'is-loaded');
      root.classList.add('is-loading');
      root.setAttribute('aria-busy', 'true');
      frame.style.height = '';
      frame.textContent = '';
      var box = h('div', 'vee-visual-state');
      var spinner = h('span', 'vee-visual-spinner');
      spinner.setAttribute('aria-hidden', 'true');
      var copy = h('div', 'vee-visual-copy');
      var badge = h('span', 'vee-visual-kind', String(spec.kind || 'visual').toUpperCase());
      var title = h('p', 'vee-visual-title', spec.title);
      var status = h('p', 'vee-visual-status', note || 'Vee is building this visual…');
      status.setAttribute('role', 'status');
      copy.appendChild(badge);
      copy.appendChild(title);
      copy.appendChild(status);
      box.appendChild(spinner);
      box.appendChild(copy);
      frame.appendChild(box);
    }

    function renderFallback(host) {
      if (typeof options.fallback === 'function') {
        try {
          if (options.fallback(host, spec) === true) return;
        } catch (_) {}
      }
      if (!host.querySelector('.vee-visual-fallback')) {
        var p = h('p', 'vee-visual-fallback', 'You can keep reading: the explanation above still teaches this idea without the visual.');
        host.appendChild(p);
      }
    }

    function fail(message) {
      if (!alive()) return;
      stop();
      root.classList.remove('is-loading', 'is-ready', 'is-loaded');
      root.classList.add('is-error');
      root.setAttribute('aria-busy', 'false');
      frame.style.height = '';
      frame.textContent = '';
      frame.style.removeProperty('--vee-visual-h');

      var box = h('div', 'vee-visual-error');
      box.setAttribute('role', 'status');
      var badge = h('span', 'vee-visual-kind', String(spec.kind || 'visual').toUpperCase());
      var title = h('p', 'vee-visual-title', spec.title);
      var copy = h('p', 'vee-visual-error-text', message || 'This visual could not be built right now.');
      box.appendChild(badge);
      box.appendChild(title);
      box.appendChild(copy);

      var actions = h('div', 'vee-visual-actions');
      var retry = h('button', 'sx-ghost vee-visual-retry', 'Retry visual');
      retry.type = 'button';
      retry.addEventListener('click', function () {
        if (destroyed) return;
        retry.disabled = true;
        retry.textContent = 'Retrying…';
        Promise.resolve()
          .then(function () {
            return typeof options.retryVisual === 'function' ? options.retryVisual(spec.visualId) : null;
          })
          .then(
            function () {
              if (destroyed) return;
              failures = 0;
              pollStarted = Date.now();
              renderLoading('Vee is rebuilding this visual…');
              schedule(120);
            },
            function () {
              if (destroyed) return;
              fail('Could not restart that visual. Check your connection and try again.');
            }
          );
      });
      actions.appendChild(retry);
      box.appendChild(actions);
      frame.appendChild(box);
      renderFallback(frame);
    }

    function registerIframe(iframeEl) {
      var entry = {
        iframe: iframeEl,
        applyHeight: function (height) {
          if (!alive()) return;
          var clamped = Math.min(1800, Math.max(160, Math.round(height)));
          root.style.setProperty('--vee-visual-ready-h', clamped + 'px');
          frame.style.setProperty('--vee-visual-h', clamped + 'px');
        }
      };
      registry.add(entry);
      regEntry = entry;
    }

    function mountReady(visual) {
      cleanupIframe();
      stop();
      root.classList.remove('is-loading', 'is-error', 'is-loaded');
      root.classList.add('is-ready');
      root.setAttribute('aria-busy', 'false');
      frame.textContent = '';
      frame.style.height = '';
      var title = String(visual.title || spec.title || 'Learning visual');
      var alt = String(visual.alt || spec.alt || title);
      root.style.setProperty('--vee-visual-ready-h', spec.height + 'px');
      frame.style.setProperty('--vee-visual-h', spec.height + 'px');

      iframe = document.createElement('iframe');
      iframe.className = 'vee-visual-iframe';
      iframe.setAttribute('sandbox', 'allow-scripts');
      iframe.setAttribute('title', title);
      iframe.setAttribute('aria-label', alt);
      iframe.setAttribute('referrerpolicy', 'no-referrer');
      iframe.setAttribute('loading', 'eager');
      iframe.srcdoc = buildSrcdoc(visual.html);
      iframe.addEventListener('load', function () {
        if (!alive()) return;
        root.classList.add('is-loaded');
      });
      registerIframe(iframe);
      frame.appendChild(iframe);
    }

    function schedule(delay) {
      if (destroyed) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(poll, delay);
    }

    function poll() {
      timer = null;
      if (!alive() || busy) return;
      if (!pollStarted) pollStarted = Date.now();
      // Builder budget is up to ~3 x 150s including repairs; stay patient while
      // it is working, then offer Retry if it really hung.
      if (Date.now() - pollStarted > 480000) {
        fail('The visual is taking too long. Retry to build it again.');
        return;
      }
      if (typeof options.fetchVisual !== 'function' || !spec.visualId) {
        fail('This visual is not connected to a builder yet.');
        return;
      }
      busy = true;
      Promise.resolve()
        .then(function () {
          return options.fetchVisual(spec.visualId);
        })
        .then(
          function (res) {
            busy = false;
            if (!alive()) return;
            var visual = res && (res.visual || res);
            if (!visual) {
              failures += 1;
              if (failures >= 4) fail('The visual could not be found. Retry to build it again.');
              else schedule(1300);
              return;
            }
            if (visual.status === 'ready' && visual.html) {
              mountReady(visual);
              return;
            }
            if (visual.status === 'error' || visual.status === 'failed' || visual.status === 'timeout') {
              fail(visual.error || 'The visual builder failed. Retry to try again.');
              return;
            }
            failures = 0;
            schedule(spec.kind === 'diagram' ? 800 : 1000);
          },
          function () {
            busy = false;
            if (!alive()) return;
            failures += 1;
            if (failures >= 6) fail('We could not reach the visual builder. Check your connection and retry.');
            else schedule(1500);
          }
        );
    }

    renderLoading();
    schedule(600);
    return root;
  }

  function mount(host, spec, opts) {
    if (!host) return null;
    var root = create(spec, opts);
    host.appendChild(root);
    return root;
  }

  function destroyAll(host) {
    if (!host || !host.querySelectorAll) return;
    host.querySelectorAll('.vee-visual').forEach(function (node) {
      if (typeof node._veeVisualDestroy === 'function') node._veeVisualDestroy();
    });
  }

  global.VeeVisual = {
    create: create,
    mount: mount,
    destroyAll: destroyAll,
    buildSrcdoc: buildSrcdoc,
    validateCsp: CSP
  };
})(window);
