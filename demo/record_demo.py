"""
End-to-end demo / test harness.

Feeds pre-recorded Hindi speech clips into the browser microphone (getUserMedia),
so the REAL pipeline runs: MediaRecorder -> /api/transcribe (Whisper) -> parser ->
read-back -> spoken confirmation -> save -> sync. Records the screen with Playwright
and logs audio events so the soundtrack can be laid back in with ffmpeg.

Usage: python demo/record_demo.py http://localhost:8000
"""
import asyncio
import hashlib
import json
import subprocess
import sys
import time
from pathlib import Path

from playwright.async_api import async_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8000"
OUT = Path(__file__).parent / "out"
CLIPS = OUT / "clips"
OUT.mkdir(exist_ok=True)
CLIPS.mkdir(exist_ok=True)

WORKER_VOICE = "hi-IN-SwaraNeural"   # sample ASHA worker voice (synthetic recording)
APP_VOICE = "hi-IN-MadhurNeural"     # app read-back voice

SCRIPT = [
    ("report", "सुनीता देवी के घर गई, सात महीने की गर्भवती है, वजन बावन किलो, बीपी एक सौ बीस बटा अस्सी, हीमोग्लोबिन नौ पॉइंट पांच, आयरन की तीस गोली दी, अगली विज़िट पंद्रह दिन बाद।"),
    ("reply", "वजन पचपन किलो है।"),
    ("reply", "हाँ, सही है।"),
    ("report", "रीना की विज़िट, नौ महीने की गर्भवती, बीपी एक सौ पचास बटा सौ, हीमोग्लोबिन साढ़े छह, पैरों में सूजन और सिर दर्द है, पीएचसी रेफर किया, कल फिर आऊंगी।"),
    ("reply", "हाँ।"),
]


def tts(text, voice, path, rate="-5%"):
    """Generate speech once (cached). Text goes through a file to avoid shell quoting issues."""
    for _ in range(4):
        if path.exists() and path.stat().st_size > 1000:
            return path
        txt = path.with_suffix(".txt")
        txt.write_text(text, encoding="utf-8")
        subprocess.run(["edge-tts", "--voice", voice, f"--rate={rate}", "--file", str(txt), "--write-media", str(path)], capture_output=True)
    raise RuntimeError(f"TTS failed for: {text[:40]}")


def dur(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)], capture_output=True, text=True)
    return float(out.stdout.strip())


INIT_JS = r"""
window.__events = []; window.__queue = [];
const realAC = window.AudioContext;
navigator.mediaDevices.getUserMedia = async () => {
  const url = window.__queue.shift();
  const ac = new realAC();
  const dest = ac.createMediaStreamDestination();
  if (url) {
    const ab = await ac.decodeAudioData(await (await fetch(url)).arrayBuffer());
    const src = ac.createBufferSource(); src.buffer = ab; src.connect(dest);
    src.start(ac.currentTime + 0.5);
    window.__events.push({ type: 'mic', url, t: Date.now() + 500, dur: ab.duration });
    window.__showCaption && window.__showCaption(url);
  }
  return dest.stream;
};
const fake = {
  _u: null, _to: null, speaking: false, pending: false, paused: false, onvoiceschanged: null,
  getVoices() { return []; },
  cancel() { if (this._u) { clearTimeout(this._to); window.__events.push({ type: 'ttscancel', t: Date.now() }); this._u = null; } },
  speak(u) {
    this._u = u;
    window.__events.push({ type: 'speakcall', t: Date.now(), text: u.text.slice(0, 30) });
    window.ttsGen(u.text).catch(e => { window.__events.push({ type: 'ttserr', t: Date.now(), err: String(e) }); return 1000; }).then(ms => {
      if (this._u !== u) window.__events.push({ type: 'ttsdrop', t: Date.now() });
      if (this._u !== u) return;
      window.__events.push({ type: 'tts', text: u.text, t: Date.now(), ms });
      this._to = setTimeout(() => { this._u = null; u.onend && u.onend(); }, ms + 250);
    });
  },
  pause() {}, resume() {}
};
Object.defineProperty(window, 'speechSynthesis', { value: fake, configurable: true });
"""


async def main():
    clip_urls = {}
    for i, (_kind, text) in enumerate(SCRIPT):
        p = tts(text, WORKER_VOICE, CLIPS / f"worker_{i}.mp3")
        clip_urls[i] = p
    tts_cache = {}

    async with async_playwright() as pw:
        browser = await pw.chromium.launch(channel="chrome", headless=True, args=["--autoplay-policy=no-user-gesture-required"])
        ctx = await browser.new_context(viewport={"width": 1280, "height": 720}, record_video_dir=str(OUT / "raw"),
                                        record_video_size={"width": 1280, "height": 720}, locale="hi-IN")
        await ctx.grant_permissions(["microphone"])

        async def tts_gen(text):
            idx = len(tts_cache)
            h = hashlib.md5(text.encode("utf-8")).hexdigest()[:12]
            p = tts(text, APP_VOICE, CLIPS / f"app_{h}.mp3", rate="+8%")
            tts_cache[idx] = (text, str(p))
            return int(dur(p) * 1000)

        await ctx.expose_function("ttsGen", tts_gen)
        await ctx.add_init_script(INIT_JS)
        # serve clips to the page from the same origin via route interception
        async def clip_route(route):
            name = route.request.url.rsplit("/", 1)[-1]
            await route.fulfill(path=str(CLIPS / name), content_type="audio/mpeg")
        await ctx.route("**/__clips/*", clip_route)

        page = await ctx.new_page()
        page.on("console", lambda m: print("console:", m.text) if m.type in ("error", "warning") else None)
        t0 = time.time() * 1000
        await page.goto(BASE)
        await page.evaluate("fetch('api/visits', {method: 'DELETE'}).catch(()=>{}); localStorage.clear();")
        await page.reload()
        await page.wait_for_function("document.getElementById('sttBadge').textContent.includes('Whisper')", timeout=600000)
        # caption overlay (demo only, clearly labelled)
        captions = {f"/__clips/worker_{i}.mp3": t for i, (_k, t) in enumerate(SCRIPT)}
        await page.evaluate("""caps => {
          const d = document.createElement('div'); d.id = '__cap';
          d.style.cssText = 'position:fixed;left:50%;bottom:18px;transform:translateX(-50%);max-width:1100px;background:rgba(20,20,20,.86);color:#fff;padding:10px 18px;border-radius:12px;font-size:18px;z-index:99;display:none;box-shadow:0 4px 18px rgba(0,0,0,.3)';
          document.body.appendChild(d);
          window.__showCaption = url => { const k = new URL(url, location.href).pathname; d.innerHTML = '🎙 <b>आशा कार्यकर्ता बोलती हैं</b> · ASHA worker speaks: ' + (caps[k] || ''); d.style.display = 'block'; clearTimeout(window.__capT); window.__capT = setTimeout(() => d.style.display = 'none', 9000); };
        }""", captions)
        await page.wait_for_timeout(2500)

        async def wait_mode(modes, timeout=120000):
            await page.wait_for_function(f"{json.dumps(modes)}.includes(document.body.dataset.mode)", timeout=timeout)

        for i, (kind, _text) in enumerate(SCRIPT):
            if kind == "report":
                await page.evaluate(f"window.__queue.push('/__clips/worker_{i}.mp3')")
                await page.click("#mic")
            # replies need no tap: the app opens the mic by itself after the read-back
            await wait_mode(["report", "confirm"], timeout=180000)
            await page.wait_for_function("!['report','confirm'].includes(document.body.dataset.mode)", timeout=120000)
            if i + 1 < len(SCRIPT) and SCRIPT[i + 1][0] == "reply":
                # queue the worker's reply before the app re-opens the mic
                await page.evaluate(f"window.__queue.push('/__clips/worker_{i + 1}.mp3')")
            else:
                await page.wait_for_function("document.body.dataset.mode === 'idle'", timeout=180000)
                await page.wait_for_timeout(2500)

        # show lists, due soon, CSV
        await page.evaluate("document.querySelector('#due').scrollIntoView({behavior: 'smooth', block: 'center'})")
        await page.wait_for_timeout(3500)
        csv = await page.evaluate("fetch('api/visits.csv').then(r => r.text())")
        (OUT / "export.csv").write_text(csv, encoding="utf-8")
        visits = await page.evaluate("window.BolApp.load()")
        events = await page.evaluate("window.__events")
        await page.screenshot(path=str(OUT / "final.png"), full_page=True)
        video_path = str(await page.video.path())
        await ctx.close()
        await browser.close()

    meta = {"t0": t0, "events": events, "tts": tts_cache, "video": video_path, "visits": visits}
    (OUT / "events.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({"video": video_path, "visits": len(visits), "events": len(events)}, ensure_ascii=False))
    for v in visits:
        print(json.dumps({k: v.get(k) for k in ("name", "visitType", "weightKg", "bp", "hb", "risk", "nextVisit", "vaccines", "synced")}, ensure_ascii=False))


asyncio.run(main())
