(function () {
  'use strict';

  if (window.__rastroAutoConsentV1) return;
  window.__rastroAutoConsentV1 = true;

  var RETRY_INTERVAL = 250;
  var RETRY_DURATION = 30000;
  var applied = { tracking: null, utm: null };
  var timer = null;

  function isApplied(name, api) {
    var previous = applied[name];
    return !!(api && typeof api.consent === 'function' && previous &&
      previous.api === api && previous.fn === api.consent);
  }

  function applyOne(name, api) {
    if (!api || typeof api.consent !== 'function' || isApplied(name, api)) return;
    var fn = api.consent;
    try {
      fn.call(api, true);
      applied[name] = { api: api, fn: fn };
    } catch (error) {
      applied[name] = null;
    }
  }

  function applyAll() {
    applyOne('tracking', window.RastroTracking);
    applyOne('utm', window.RastroUTM);
    var complete = isApplied('tracking', window.RastroTracking) && isApplied('utm', window.RastroUTM);
    if (complete && timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
    return complete;
  }

  function start() {
    if (applyAll() || timer !== null) return;
    var deadline = Date.now() + RETRY_DURATION;
    timer = window.setInterval(function () {
      if (applyAll() || Date.now() >= deadline) {
        window.clearInterval(timer);
        timer = null;
      }
    }, RETRY_INTERVAL);
  }

  document.addEventListener('load', function (event) {
    var target = event.target;
    if (!target || target.tagName !== 'SCRIPT' || !target.src) return;
    try {
      var path = new URL(target.src, document.baseURI).pathname;
      if (/\/collector\/(?:v2|utms)\//i.test(path)) start();
    } catch (error) {
      // URLs inválidas são ignoradas; a escolha não depende delas.
    }
  }, true);
  window.addEventListener('pageshow', start);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'hidden') start();
  });

  start();
}());
