/**
 * Hybrid Transpose & Tempo Sync (Always-On)
 * 1. Transpose:
 *    - Never alters playback tempo (no audio stretching)
 *    - Unified debounce (80ms cached / 200ms uncached) + sequence guard (prevents multi-tap revert)
 *    - Background pre-render for neighbor keys (-3 to +3 semitones)
 * 2. Tempo:
 *    - Debounces rapid BPM changes while keeping current audio playing smoothly
 *    - Mathematically syncs playback position on completion: newTime = oldTime * (newDuration / oldDuration)
 */
(function () {
  "use strict";

  var CACHED_DEBOUNCE_MS = 80;
  var RENDER_DEBOUNCE_MS = 200;
  var TEMPO_DEBOUNCE_MS = 220;
  var PRELOAD_DELAY_MS = 900;
  var NEIGHBOR_OFFSETS = [-1, 1, -2, 2, -3, 3];

  var debounceTimer = null;
  var preloadTimer = null;
  var latestTargetTranspose = null;
  var swapSeq = 0;

  var tempoTimer = null;
  var tempoPollTimer = null;
  var tempoPending = false;
  var tempoBaseDur = 0;
  var tempoBaseRate = 0;
  var latestTempoBpm = null;
  var tempoSeq = 0;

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
    var originalSetTempoBpm = MidiEngine.setTempoBpm;

    if (typeof originalLoadMidi === "function") {
      MidiEngine.loadMidi = function (url, opts) {
        if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
        if (preloadTimer) { clearTimeout(preloadTimer); preloadTimer = null; }
        if (tempoTimer) { clearTimeout(tempoTimer); tempoTimer = null; }
        if (tempoPollTimer) { clearInterval(tempoPollTimer); tempoPollTimer = null; }
        tempoPending = false;
        tempoBaseDur = 0;
        tempoBaseRate = 0;
        latestTargetTranspose = null;
        swapSeq += 1;
        tempoSeq += 1;
        return originalLoadMidi.apply(this, arguments).then(function (res) {
          var t = (opts && typeof opts.transpose === "number") ? opts.transpose : MidiEngine.getTranspose();
          var inst = (opts && typeof opts.instrument === "number") ? opts.instrument : MidiEngine.getInstrument();
          scheduleNeighborPreload(url, t, inst);
          return res;
        });
      };
    }

    if (typeof originalSetTempoBpm === "function") {
      MidiEngine.setTempoBpm = function (bpm, opts) {
        if ((opts && opts.skipApply) || !MidiEngine.getCurrentMidiUrl()) {
          return originalSetTempoBpm.apply(this, arguments);
        }

        if (!tempoPending) {
          tempoBaseDur = MidiEngine.getDuration();
          tempoBaseRate = MidiEngine.getTempoRate();
          tempoPending = true;
        }

        latestTempoBpm = bpm;
        var myTempoSeq = ++tempoSeq;

        // Update UI & internal target BPM immediately without triggering worker yet
        var ret = originalSetTempoBpm.call(this, bpm, { skipApply: true });

        if (tempoTimer) clearTimeout(tempoTimer);
        if (tempoPollTimer) { clearInterval(tempoPollTimer); tempoPollTimer = null; }

        var self = this;
        tempoTimer = setTimeout(function () {
          tempoTimer = null;
          if (myTempoSeq !== tempoSeq) return;

          var oldDur = tempoBaseDur;
          var oldRate = tempoBaseRate;

          originalSetTempoBpm.call(self, latestTempoBpm, { skipApply: false });

          var startedAt = Date.now();
          tempoPollTimer = setInterval(function () {
            if (myTempoSeq !== tempoSeq) {
              clearInterval(tempoPollTimer);
              tempoPollTimer = null;
              return;
            }
            if (!MidiEngine.isLoading() || Date.now() - startedAt > 15000) {
              clearInterval(tempoPollTimer);
              tempoPollTimer = null;
              tempoPending = false;
              tempoBaseDur = 0;
              tempoBaseRate = 0;

              if (myTempoSeq !== tempoSeq) return;

              var newDur = MidiEngine.getDuration();
              var newRate = MidiEngine.getTempoRate();
              var ratio = (oldDur > 0 && newDur > 0)
                ? (newDur / oldDur)
                : ((oldRate > 0 && newRate > 0) ? (oldRate / newRate) : 1);

              if (Math.abs(ratio - 1) > 0.002 && newDur > 0) {
                var curTime = MidiEngine.getTime();
                var syncedTime = Math.max(0, Math.min(curTime * ratio, Math.max(0, newDur - 0.1)));
                try {
                  MidiEngine.seek(syncedTime);
                } catch (e) {}
              }
            }
          }, 25);
        }, TEMPO_DEBOUNCE_MS);

        return ret;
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
