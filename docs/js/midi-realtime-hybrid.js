/**
 * Hybrid Transpose (Tempo-Preserving, Always-On)
 * - Never alters playback tempo (no audio buffer stretching/detune)
 * - 180ms debounce for rapid key changes before clean FluidSynth render
 * - Background pre-render for neighbor keys (-3 to +3 semitones)
 */
(function () {
  "use strict";

  var DEBOUNCE_MS = 180;
  var PRELOAD_DELAY_MS = 900;
  var NEIGHBOR_OFFSETS = [-1, 1, -2, 2, -3, 3];

  var debounceTimer = null;
  var preloadTimer = null;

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
        return originalLoadMidi.apply(this, arguments).then(function (res) {
          var t = (opts && typeof opts.transpose === "number") ? opts.transpose : MidiEngine.getTranspose();
          var inst = (opts && typeof opts.instrument === "number") ? opts.instrument : MidiEngine.getInstrument();
          scheduleNeighborPreload(url, t, inst);
          return res;
        });
      };
    }

    window.swapTranspose = async function (targetTranspose) {
      var url = MidiEngine.getCurrentMidiUrl();
      if (!url) return;

      var inst = MidiEngine.getInstrument();

      // 1. Instant cache hit (exact tempo, clean FluidSynth audio)
      if (MidiEngine.hasPreloaded(url, targetTranspose, inst)) {
        if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
        var res = await originalSwapTranspose.call(this, targetTranspose);
        scheduleNeighborPreload(url, targetTranspose, inst);
        return res;
      }

      // 2. Debounce rapid clicks before triggering FluidSynth render (preserves exact tempo)
      if (debounceTimer) clearTimeout(debounceTimer);
      var self = this;
      return new Promise(function (resolve) {
        debounceTimer = setTimeout(async function () {
          debounceTimer = null;
          try {
            await originalSwapTranspose.call(self, targetTranspose);
            scheduleNeighborPreload(url, targetTranspose, inst);
          } catch (err) {}
          resolve();
        }, DEBOUNCE_MS);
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
