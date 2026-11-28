/**
 * Site-wide notice: Veelearn has run out of AI credits.
 * Loaded with `defer` on every full page; renders one warm top bar and does
 * nothing inside an iframe, so embedded simulators and players stay clean.
 */
(function () {
  'use strict';

  var DONATE_URL = 'https://hcb.hackclub.com/donations/start/veelearn';
  var NOTICE_ID = 'vee-ai-credit-notice';
  var HEIGHT_VAR = '--vee-ai-notice-height';

  var CSS = [
    '#vee-ai-credit-notice{position:relative;z-index:900;width:100%;background:linear-gradient(100deg,#FFF8F1 0%,#FFEFDF 55%,#FFE7D1 100%);border-bottom:1px solid #F3D9C4;box-shadow:0 6px 18px rgba(154,52,18,.08);font-family:"Nunito","Segoe UI",system-ui,-apple-system,sans-serif!important;line-height:1.45;}',
    '#vee-ai-credit-notice *{box-sizing:border-box;}',
    '#vee-ai-credit-notice .vee-ai-inner{max-width:1320px;margin:0 auto;padding:9px 18px;display:flex;align-items:center;gap:14px;flex-wrap:wrap;}',
    '#vee-ai-credit-notice .vee-ai-badge{flex:0 0 auto;display:inline-flex;align-items:center;gap:6px;padding:4px 9px;border-radius:999px;background:rgba(234,88,12,.10);border:1px solid rgba(234,88,12,.38);color:#9A3412!important;font-size:10.5px;font-weight:800;letter-spacing:.09em;text-transform:uppercase;white-space:nowrap;}',
    '#vee-ai-credit-notice .vee-ai-badge::before{content:"";width:6px;height:6px;border-radius:50%;background:#EA580C;box-shadow:0 0 0 3px rgba(234,88,12,.14);}',
    '#vee-ai-credit-notice .vee-ai-copy{flex:1 1 460px;min-width:0;font-size:13px;color:#5A3A28!important;}',
    '#vee-ai-credit-notice .vee-ai-copy strong{color:#1F120B!important;font-weight:800;}',
    '#vee-ai-credit-notice .vee-ai-copy a{color:#C2410C!important;font-weight:800;text-decoration:underline;text-underline-offset:2px;}',
    '#vee-ai-credit-notice .vee-ai-cta{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;gap:7px;padding:8px 14px;border-radius:8px;background:#EA580C;color:#FFFFFF!important;font-size:13px;font-weight:800;text-decoration:none;box-shadow:0 2px 0 #9A3412;white-space:nowrap;transition:background .15s ease,transform .15s ease;}',
    '#vee-ai-credit-notice .vee-ai-cta:hover{background:#F97316;transform:translateY(-1px);}',
    '#vee-ai-credit-notice .vee-ai-cta span{color:inherit!important;}',
    // The logged-in learner dashboard is a fixed, full-screen layer. Leave the
    // banner its height at the top of the viewport and start the shell below it.
    'body.learner-shell-active #learner-shell{top:var(--vee-ai-notice-height,0px)!important;}',
    'body.learner-shell-active .ls-mobile-toggle{top:calc(var(--vee-ai-notice-height,0px) + 12px)!important;}',
    'body.learner-shell-active #learner-sidebar{top:var(--vee-ai-notice-height,0px)!important;}',
    // Studio pages pin the body to the viewport and hide overflow. Reserve the
    // banner's height with padding so their bottom row is not clipped.
    'body.vee-ai-fixed-app{position:relative!important;height:100vh!important;padding-top:var(--vee-ai-notice-height,0px)!important;box-sizing:border-box!important;}',
    'body.vee-ai-fixed-app>#vee-ai-credit-notice{position:absolute;top:0;left:0;right:0;}',
    '@media (max-width:720px){#vee-ai-credit-notice .vee-ai-inner{padding:9px 12px;gap:8px;}#vee-ai-credit-notice .vee-ai-copy{flex-basis:100%;font-size:12.5px;}#vee-ai-credit-notice .vee-ai-cta{width:100%;}#vee-ai-credit-notice .vee-ai-badge{font-size:10px;}}',
    '@media print{#vee-ai-credit-notice{display:none!important;}}'
  ].join('');

  function syncHeight() {
    var notice = document.getElementById(NOTICE_ID);
    if (!notice) return;
    document.documentElement.style.setProperty(HEIGHT_VAR, notice.offsetHeight + 'px');
  }

  function usesFixedViewport() {
    var cs = getComputedStyle(document.body);
    var height = document.body.getBoundingClientRect().height;
    return cs.overflowY === 'hidden' && Math.abs(height - window.innerHeight) < 2;
  }

  function mount() {
    if (!document.body || document.getElementById(NOTICE_ID)) return;

    if (usesFixedViewport()) document.body.classList.add('vee-ai-fixed-app');

    var style = document.createElement('style');
    style.id = NOTICE_ID + '-styles';
    style.textContent = CSS;
    document.head.appendChild(style);

    var notice = document.createElement('div');
    notice.id = NOTICE_ID;
    notice.setAttribute('role', 'region');
    notice.setAttribute('aria-label', 'Veelearn AI funding notice');
    notice.innerHTML =
      '<div class="vee-ai-inner">' +
        '<span class="vee-ai-badge">AI credits</span>' +
        '<div class="vee-ai-copy">' +
          '<strong>Veelearn has run out of AI credits.</strong> ' +
          "We're a teen-built nonprofit with no donations yet, so replies now use a slow free model that may miss what you meant. " +
          '<strong>Veelearn credits will be back in the next couple of weeks.</strong> ' +
          '<a href="' + DONATE_URL + '" target="_blank" rel="noopener noreferrer">Donations</a> are 100% tax-deductible and keep tutoring free for teens.' +
        '</div>' +
        '<a class="vee-ai-cta" href="' + DONATE_URL + '" target="_blank" rel="noopener noreferrer">Donate to keep it free <span aria-hidden="true">&rarr;</span></a>' +
      '</div>';

    document.body.insertBefore(notice, document.body.firstChild);
    syncHeight();
    window.addEventListener('load', syncHeight);
    window.addEventListener('resize', syncHeight);
  }

  // An embedded player or simulator already sits inside the site; a banner
  // there would show twice or cover the tool.
  if (window.self !== window.top) return;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount, { once: true });
  } else {
    mount();
  }
})();
