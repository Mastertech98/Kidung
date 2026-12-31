/**
 * Hybrid Transpose (Tempo-Preserving, Race-Free, Always-On)
 * - Never alters playback tempo (no audio stretching)
 * - Debounces ALL rapid clicks (cached: 80ms, uncached: 200ms) so multi-tap never reverts
 * - Background pre-render for neighbor keys (-3 to +3 semitones)
 */
(function () {
  "use strict";

  var CACHED_DEBOUNCE_MS = 80;
  var RENDER_DEBOUNCE_MS = 200;
  var PRELOAD_DELAY_MS = 900;
  var NEIGHBOR_OFFSETS = [-1, 1, -2, 2, -3, 3];

  var debounceTimer = null;
  var preloadTimer = null;
  var latestTargetTranspose = null;
  var swapSeq = 0;

  function scheduleNeighborPreload(url, centerTranspose, instrument) {
    if (!url || typeof MidiEngine === "undefined") return;
    if (preloadTimer) clearTimeout(preloadTimer);

    preloadTimer = setTimeout(function () {
      preloadTimer = null;
      if (MidiEngine.getCurrentMidiUrl() !== url) return;
      var inst = typeof instrument === "number" ? instrument : -1;
      var targets = [];
      NEIGHBOR_OFFSETS.forEach(function (offset) {
        var t = centerTranspose + offset;
        if (t >= -11 && t <= 11 && !MidiEngine.hasPreloaded(url, t, inst)) {
          targets.push({ url: url, transpose: t, instrument: inst });
        }
      });
      if (targets.length > 0) {
        try {
          MidiEngine.preloadMultiple(targets);
        } catch (e) {}
      }
    }, PRELOAD_DELAY_MS);
  }

  function installHook() {
    if (typeof window.swapTranspose !== "function" || typeof window.MidiEngine === "undefined") {
      return false;
    }

    var originalSwapTranspose = window.swapTranspose;
    var originalLoadMidi = MidiEngine.loadMidi;

    if (typeof originalLoadMidi === "function") {
      MidiEngine.loadMidi = function (url, opts) {
        if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
        if (preloadTimer) { clearTimeout(preloadTimer); preloadTimer = null; }
        latestTargetTranspose = null;
        swapSeq += 1;
        return originalLoadMidi.apply(this, arguments).then(function (res) {
          var t = (opts && typeof opts.transpose === "number") ? opts.transpose : MidiEngine.getTranspose();
          var inst = (opts && typeof opts.instrument === "number") ? opts.instrument : MidiEngine.getInstrument();
          scheduleNeighborPreload(url, t, inst);
          return res;
        });
      };
    }

    window.swapTranspose = function (targetTranspose) {
      var url = MidiEngine.getCurrentMidiUrl();
      if (!url) return Promise.resolve();

      latestTargetTranspose = targetTranspose;
      var mySeq = ++swapSeq;
      var inst = MidiEngine.getInstrument();
      var isCached = MidiEngine.hasPreloaded(url, targetTranspose, inst);
      var waitMs = isCached ? CACHED_DEBOUNCE_MS : RENDER_DEBOUNCE_MS;

      if (debounceTimer) clearTimeout(debounceTimer);
      var self = this;

      return new Promise(function (resolve) {
        debounceTimer = setTimeout(async function () {
          debounceTimer = null;
          if (mySeq !== swapSeq) {
            resolve();
            return;
          }
          var finalTarget = latestTargetTranspose;
          window._transposeSwapGeneration = (window._transposeSwapGeneration || 0) + 1;
          try {
            await originalSwapTranspose.call(self, finalTarget);
            if (mySeq === swapSeq) {
              scheduleNeighborPreload(url, finalTarget, MidiEngine.getInstrument());
            }
          } catch (err) {}
          resolve();
        }, waitMs);
      });
    };

    return true;
  }

  function boot() {
    if (installHook()) return;
    var attempts = 0;
    var iv = setInterval(function () {
      attempts += 1;
      if (installHook() || attempts > 80) {
        clearInterval(iv);
      }
    }, 150);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
