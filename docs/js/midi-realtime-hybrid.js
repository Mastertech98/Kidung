/**
 * Prototype: Hybrid Real-time Transpose (Live Pitch-Shift Bridge + Debounce + Neighbor Pre-render)
 * Combines instant 0ms pitch feedback with clean FluidSynth background rendering and +/-1 caching.
 */
(function () {
  "use strict";

  var STORAGE_KEY = "midi-hybrid-proto";
  var DEBOUNCE_MS = 180;
  var PRELOAD_DELAY_MS = 1200;

  var params = new URLSearchParams(window.location.search);
  if (params.get("hybrid") === "0") {
    try { localStorage.setItem(STORAGE_KEY, "false"); } catch (e) {}
  } else if (params.get("hybrid") === "1") {
    try { localStorage.setItem(STORAGE_KEY, "true"); } catch (e) {}
  }

  function isEnabled() {
    try {
      return localStorage.getItem(STORAGE_KEY) !== "false";
    } catch (e) {
      return true;
    }
  }

  function setEnabled(val) {
    try {
      localStorage.setItem(STORAGE_KEY, val ? "true" : "false");
    } catch (e) {}
  }

  var debounceTimer = null;
  var preloadTimer = null;
  var statusEl = null;
  var toggleBtn = null;
  var lastKnownUrl = "";

  function updatePill(statusText) {
    if (toggleBtn) {
      var on = isEnabled();
      toggleBtn.textContent = on ? "⚡ Hybrid: ON" : "⚡ Hybrid: OFF";
      toggleBtn.classList.toggle("is-on", on);
    }
    if (statusEl && typeof statusText === "string") {
      statusEl.textContent = statusText;
    }
  }

  function scheduleNeighborPreload(url, centerTranspose, instrument) {
    if (!isEnabled() || !url || typeof MidiEngine === "undefined") return;
    if (preloadTimer) clearTimeout(preloadTimer);

    preloadTimer = setTimeout(function () {
      preloadTimer = null;
      if (!isEnabled() || MidiEngine.getCurrentMidiUrl() !== url) return;
      var inst = typeof instrument === "number" ? instrument : -1;
      var targets = [];
      [-1, 1].forEach(function (offset) {
        var t = centerTranspose + offset;
        if (t >= -11 && t <= 11 && !MidiEngine.hasPreloaded(url, t, inst)) {
          targets.push({ url: url, transpose: t, instrument: inst });
        }
      });
      if (targets.length > 0) {
        updatePill("Preload ±1...");
        try {
          MidiEngine.preloadMultiple(targets);
        } catch (e) {}
        setTimeout(function () {
          if (MidiEngine.getCurrentMidiUrl() === url) {
            updatePill("Siap (Cache ±1)");
          }
        }, 1200);
      }
    }, PRELOAD_DELAY_MS);
  }

  function createPrototypePill() {
    if (document.getElementById("midi-hybrid-proto-pill")) return;

    var style = document.createElement("style");
    style.textContent = [
      "#midi-hybrid-proto-pill {",
      "  position: fixed;",
      "  left: 12px;",
      "  bottom: calc(var(--bottom-nav-height, 72px) + var(--safe-area-bottom, 0px) + 10px);",
      "  z-index: 950;",
      "  display: inline-flex;",
      "  align-items: center;",
      "  gap: 8px;",
      "  padding: 5px 10px;",
      "  border-radius: 999px;",
      "  background: rgba(24, 22, 18, 0.86);",
      "  border: 1px solid rgba(201, 162, 39, 0.35);",
      "  color: #e8e3db;",
      "  font-family: system-ui, -apple-system, sans-serif;",
      "  font-size: 11px;",
      "  backdrop-filter: blur(8px);",
      "  box-shadow: 0 4px 14px rgba(0,0,0,0.35);",
      "}",
      "#midi-hybrid-proto-pill button {",
      "  background: rgba(201, 162, 39, 0.16);",
      "  color: #e6c665;",
      "  border: 1px solid rgba(201, 162, 39, 0.4);",
      "  border-radius: 999px;",
      "  padding: 2px 8px;",
      "  font-size: 11px;",
      "  font-weight: 600;",
      "  cursor: pointer;",
      "}",
      "#midi-hybrid-proto-pill button:not(.is-on) {",
      "  background: rgba(255,255,255,0.08);",
      "  color: #aaa;",
      "  border-color: rgba(255,255,255,0.2);",
      "}",
      "#midi-hybrid-proto-status {",
      "  color: #cdc6bc;",
      "  max-width: 150px;",
      "  white-space: nowrap;",
      "  overflow: hidden;",
      "  text-overflow: ellipsis;",
      "}"
    ].join("\n");
    document.head.appendChild(style);

    var pill = document.createElement("div");
    pill.id = "midi-hybrid-proto-pill";
    pill.title = "Prototype Hybrid Real-time Transpose (Live Shift + Debounce + Preload ±1)";

    toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.addEventListener("click", function () {
      var next = !isEnabled();
      setEnabled(next);
      updatePill(next ? "Siap" : "Mode Asli");
    });

    statusEl = document.createElement("span");
    statusEl.id = "midi-hybrid-proto-status";

    pill.appendChild(toggleBtn);
    pill.appendChild(statusEl);
    document.body.appendChild(pill);
    updatePill(isEnabled() ? "Siap" : "Mode Asli");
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
        lastKnownUrl = url || "";
        return originalLoadMidi.apply(this, arguments).then(function (res) {
          var t = (opts && typeof opts.transpose === "number") ? opts.transpose : MidiEngine.getTranspose();
          var inst = (opts && typeof opts.instrument === "number") ? opts.instrument : MidiEngine.getInstrument();
          scheduleNeighborPreload(url, t, inst);
          return res;
        });
      };
    }

    window.swapTranspose = async function (targetTranspose) {
      if (!isEnabled()) {
        updatePill("Mode Asli");
        return originalSwapTranspose.call(this, targetTranspose);
      }

      var url = MidiEngine.getCurrentMidiUrl();
      if (!url) return;

      var inst = MidiEngine.getInstrument();
      var rendered = MidiEngine.getRenderedTranspose();

      // 1. Instant cache hit (from neighbor pre-render or prior render)
      if (MidiEngine.hasPreloaded(url, targetTranspose, inst)) {
        if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
        try { MidiEngine.applyDetuneOffset(0); } catch (e) {}
        updatePill("Cache Hit ⚡ (" + (targetTranspose >= 0 ? "+" : "") + targetTranspose + ")");
        var res = await originalSwapTranspose.call(this, targetTranspose);
        scheduleNeighborPreload(url, targetTranspose, inst);
        return res;
      }

      // 2. Immediate 0ms audible pitch shift while playing
      var delta = targetTranspose - rendered;
      if (MidiEngine.isPlaying()) {
        try {
          MidiEngine.applyDetuneOffset(delta);
        } catch (e) {}
      }
      updatePill("Live Shift (" + (targetTranspose >= 0 ? "+" : "") + targetTranspose + ")...");

      // 3. Debounce rapid clicks before triggering clean FluidSynth render
      if (debounceTimer) clearTimeout(debounceTimer);
      var self = this;
      return new Promise(function (resolve) {
        debounceTimer = setTimeout(async function () {
          debounceTimer = null;
          updatePill("Render FluidSynth...");
          try {
            await originalSwapTranspose.call(self, targetTranspose);
            try { MidiEngine.applyDetuneOffset(0); } catch (e) {}
            updatePill("Siap (" + (targetTranspose >= 0 ? "+" : "") + targetTranspose + ")");
            scheduleNeighborPreload(url, targetTranspose, inst);
          } catch (err) {
            updatePill("Fallback Asli");
          }
          resolve();
        }, DEBOUNCE_MS);
      });
    };

    createPrototypePill();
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
