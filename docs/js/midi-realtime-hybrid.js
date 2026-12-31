/**
 * Hybrid Transpose & Tempo Sync (Always-On)
 * 1. Transpose:
 *    - Never alters playback tempo (no audio stretching)
 *    - Unified debounce (80ms cached / 200ms uncached) + sequence guard (prevents multi-tap revert)
 *    - Background pre-render for neighbor keys (-3 to +3 semitones)
 * 2. Tempo:
 *    - Debounces rapid BPM changes (220ms) while keeping current audio playing smoothly
 *    - Exact tempo-rate scaling happens inside MidiEngine's he() before crossfade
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

        latestTempoBpm = bpm;
        var myTempoSeq = ++tempoSeq;

        // Update UI & internal target BPM immediately without triggering worker yet
        var ret = originalSetTempoBpm.call(this, bpm, { skipApply: true });

        if (tempoTimer) clearTimeout(tempoTimer);
        var self = this;
        tempoTimer = setTimeout(function () {
          tempoTimer = null;
          if (myTempoSeq !== tempoSeq) return;
          originalSetTempoBpm.call(self, latestTempoBpm, { skipApply: false });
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

  function setupMiniPlayerDockAndToggle() {
    var mp = document.getElementById("mini-player");
    if (!mp || document.getElementById("mini-player-vis-toggle")) return;

    var btn = document.createElement("button");
    btn.id = "mini-player-vis-toggle";
    btn.type = "button";

    function syncState() {
      var isHiddenByApp = mp.classList.contains("is-hidden");
      document.body.classList.toggle("has-active-mini-player", !isHiddenByApp);

      var userHidden = document.body.classList.contains("mini-player-user-hidden");
      btn.innerHTML = userHidden
        ? '<span class="material-symbols-outlined" style="font-size:15px">music_note</span><span>Tampilkan Player</span>'
        : '<span class="material-symbols-outlined" style="font-size:15px">expand_more</span><span>Sembunyikan</span>';

      if (!isHiddenByApp && !userHidden) {
        var h = mp.offsetHeight || 148;
        document.documentElement.style.setProperty("--mini-player-actual-height", h + "px");
      }
    }

    btn.addEventListener("click", function () {
      document.body.classList.toggle("mini-player-user-hidden");
      syncState();
    });

    document.body.appendChild(btn);

    if (typeof ResizeObserver !== "undefined") {
      new ResizeObserver(syncState).observe(mp);
    }
    if (typeof MutationObserver !== "undefined") {
      new MutationObserver(syncState).observe(mp, { attributes: true, attributeFilter: ["class"] });
    }
    syncState();
  }

  function setupMobileNumericKeyboard() {
    // Enforce numeric keypad on all tempo inputs
    ["custom-tempo-input", "mini-tempo-input", "lyrics-tempo-label"].forEach(function (id) {
      var el = document.getElementById(id);
      if (el && el.getAttribute("inputmode") !== "numeric") {
        el.setAttribute("inputmode", "numeric");
      }
    });

    var isMobile = (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) ||
      /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "");
    if (!isMobile) return;

    var searchContainer = document.getElementById("search-container");
    var searchInput = document.getElementById("search-input");
    if (!searchContainer || !searchInput || document.getElementById("search-kb-toggle")) return;

    var mode = "numeric";
    searchInput.setAttribute("inputmode", "numeric");

    var kbBtn = document.createElement("button");
    kbBtn.id = "search-kb-toggle";
    kbBtn.type = "button";
    kbBtn.title = "Ganti mode keyboard (Angka / Teks)";
    kbBtn.setAttribute("aria-label", "Ganti mode keyboard");

    function updateBtn() {
      if (mode === "numeric") {
        kbBtn.textContent = "ABC";
        kbBtn.classList.remove("is-full-kb");
      } else {
        kbBtn.textContent = "123";
        kbBtn.classList.add("is-full-kb");
      }
    }

    kbBtn.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      mode = mode === "numeric" ? "text" : "numeric";
      searchInput.setAttribute("inputmode", mode);
      updateBtn();
      try {
        searchInput.blur();
        setTimeout(function () {
          searchInput.focus();
        }, 40);
      } catch (err) {}
    });

    var clearBtn = document.getElementById("clear-search");
    if (clearBtn && clearBtn.parentNode === searchContainer) {
      searchContainer.insertBefore(kbBtn, clearBtn);
    } else {
      searchContainer.appendChild(kbBtn);
    }
    updateBtn();
  }

  function boot() {
    setupMiniPlayerDockAndToggle();
    setupMobileNumericKeyboard();
    if (installHook()) return;
    var attempts = 0;
    var iv = setInterval(function () {
      attempts += 1;
      setupMiniPlayerDockAndToggle();
      setupMobileNumericKeyboard();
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
