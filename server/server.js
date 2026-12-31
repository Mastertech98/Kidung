const express = require("express");
const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 7860;
const BASE_ASSETS_URL =
  process.env.BASE_ASSETS_URL ||
  "https://raw.githubusercontent.com/Mastertech98/Kidung/master/docs/assets";
const CACHE_DIR = path.join(os.tmpdir(), "kidung-audio-cache");
const SF2_PATH = path.join(os.tmpdir(), "soundfont.sf2");

fs.mkdirSync(CACHE_DIR, { recursive: true });

app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

async function ensureSoundfont() {
  if (fs.existsSync(SF2_PATH) && fs.statSync(SF2_PATH).size > 100000) return;
  const sfUrl = `${BASE_ASSETS_URL}/soundfont/GeneralUser-GS.sf2`;
  const resp = await fetch(sfUrl);
  if (!resp.ok) throw new Error(`Failed to fetch SF2: ${resp.status}`);
  const buf = Buffer.from(await resp.arrayBuffer());
  fs.writeFileSync(SF2_PATH, buf);
}

function runCmd(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 60000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr || err.message));
      resolve(stdout);
    });
  });
}

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/render", async (req, res) => {
  try {
    const file = String(req.query.file || "").replace(/[^a-zA-Z0-9_.\- ]/g, "");
    if (!file || !file.endsWith(".mid")) {
      return res.status(400).json({ error: "Missing or invalid ?file=xxx.mid" });
    }
    const transpose = Math.max(-12, Math.min(12, parseInt(req.query.transpose || "0", 10) || 0));
    const key = crypto.createHash("sha1").update(`${file}|${transpose}`).digest("hex");
    const outMp3 = path.join(CACHE_DIR, `${key}.mp3`);

    if (fs.existsSync(outMp3)) {
      res.setHeader("Content-Type", "audio/mpeg");
      return fs.createReadStream(outMp3).pipe(res);
    }

    await ensureSoundfont();
    const midUrl = `${BASE_ASSETS_URL}/midi/${encodeURIComponent(file)}`;
    const midResp = await fetch(midUrl);
    if (!midResp.ok) return res.status(404).json({ error: "MIDI not found" });

    const midPath = path.join(CACHE_DIR, `${key}.mid`);
    const wavPath = path.join(CACHE_DIR, `${key}.wav`);
    fs.writeFileSync(midPath, Buffer.from(await midResp.arrayBuffer()));

    const args = ["-ni", "-g", "1.0", "-r", "44100", "-F", wavPath];
    if (transpose !== 0) args.push("-o", `synth.midi-transpose=${transpose}`);
    args.push(SF2_PATH, midPath);

    await runCmd("fluidsynth", args);
    await runCmd("ffmpeg", ["-y", "-i", wavPath, "-codec:a", "libmp3lame", "-b:a", "96k", outMp3]);

    try { fs.unlinkSync(midPath); fs.unlinkSync(wavPath); } catch {}

    res.setHeader("Content-Type", "audio/mpeg");
    fs.createReadStream(outMp3).pipe(res);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`Kidung FluidSynth server listening on port ${PORT}`);
});
