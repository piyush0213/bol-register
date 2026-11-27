"""Assemble the demo video: intro card + live app recording (with its audio laid back in) + outro card."""
import asyncio
import json
import subprocess
from pathlib import Path

from playwright.async_api import async_playwright

OUT = Path(__file__).parent / "out"
CLIPS = OUT / "clips"
TRIM = 2.5  # seconds of page-load at the start of the raw recording
NARRATOR = "en-IN-NeerjaNeural"

CARDS = {
    "intro": {
        "html": """<div class=k>Build for Bharat · Healthcare access</div>
<h1>बोल-रजिस्टर <span>Bol-Register</span></h1>
<p class=big>A voice-first visit register for India's ASHA health workers.</p>
<p>~1 million ASHAs log every home visit twice: on paper, then again on a phone portal, often late at night.
With Bol-Register she <b>speaks the visit once, in Hindi</b>. The app fills the record, reads it back, and she says <b>“haan”</b> to save it.</p>
<p class=note>Demo: sample Hindi voice clips are played into the app's microphone. Transcription, parsing, read-back and saving are live and unedited.</p>""",
        "say": "Meet Bol-Register: a voice-first visit register for India's ASHA health workers. Today, an ASHA writes every home visit twice: on paper, then again in a portal, often late at night. With Bol-Register, she speaks the visit once, in Hindi. The app fills in the record, reads it back to her, and she just says haan to save it.",
    },
    "outro": {
        "html": """<h1 class=sm>What you just saw</h1>
<ul>
<li>🎙 One spoken sentence → a structured visit record (weight, BP, Hb, IFA, vaccines, next visit)</li>
<li>🔁 Spoken read-back + <b>voice confirmation</b> and voice corrections. No typing needed</li>
<li>⚠ Instant high-risk alerts: high BP, severe anaemia, danger signs</li>
<li>📴 Works offline. Speech is recognised on-premise with open-source Whisper. <b>No API keys</b></li>
<li>⬇ Exports a register-format CSV for portal entry</li>
</ul>
<p class=code>git clone github.com/piyush0213/bol-register &nbsp;→&nbsp; docker compose up</p>""",
        "say": "So one spoken sentence becomes a complete visit record. She confirms or corrects it by voice, and high-risk mothers are flagged instantly. Speech is recognised on-premise with open-source Whisper, so it works offline, with no API keys. Run it yourself with docker compose up.",
    },
}

CSS = """<style>
body{margin:0;width:1280px;height:720px;display:flex;flex-direction:column;justify-content:center;padding:0 90px;box-sizing:border-box;
background:linear-gradient(135deg,#0f5132,#146c43);color:#fff;font-family:'Nirmala UI','Segoe UI',sans-serif}
.k{font-size:20px;letter-spacing:.08em;text-transform:uppercase;opacity:.8}
h1{font-size:64px;margin:10px 0 6px} h1 span{font-size:36px;opacity:.85;font-weight:500} h1.sm{font-size:44px}
p{font-size:25px;line-height:1.45;max-width:1080px;margin:10px 0} .big{font-size:31px;font-weight:600}
ul{font-size:27px;line-height:1.7;padding-left:0;list-style:none} b{color:#ffe08a}
.note{font-size:18px;opacity:.75;margin-top:26px;border-top:1px solid rgba(255,255,255,.3);padding-top:12px}
.code{font-family:Consolas,monospace;font-size:24px;background:rgba(0,0,0,.25);padding:12px 18px;border-radius:10px;display:inline-block}
</style>"""


def run(cmd):
    subprocess.run(cmd, check=True, capture_output=True)


def dur(p):
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(p)], capture_output=True, text=True)
    return float(r.stdout.strip())


async def render_cards():
    async with async_playwright() as pw:
        b = await pw.chromium.launch(channel="chrome")
        pg = await b.new_page(viewport={"width": 1280, "height": 720})
        for name, c in CARDS.items():
            await pg.set_content("<meta charset=utf-8>" + CSS + "<body>" + c["html"])
            await pg.screenshot(path=str(OUT / f"{name}.png"))
        await b.close()


def card_video(name):
    txt = OUT / f"{name}.txt"
    txt.write_text(CARDS[name]["say"], encoding="utf-8")
    mp3 = OUT / f"{name}.mp3"
    run(["edge-tts", "--voice", NARRATOR, "--rate=+5%", "--file", str(txt), "--write-media", str(mp3)])
    d = dur(mp3) + 0.8
    mp4 = OUT / f"{name}.mp4"
    run(["ffmpeg", "-y", "-loop", "1", "-i", str(OUT / f"{name}.png"), "-i", str(mp3), "-filter_complex",
         f"[1:a]adelay=300|300,apad,atrim=0:{d},aresample=44100,aformat=channel_layouts=stereo[a]", "-map", "0:v", "-map", "[a]",
         "-t", f"{d}", "-r", "30", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", str(mp4)])
    return mp4


def app_video():
    m = json.loads((OUT / "events.json").read_text(encoding="utf-8"))
    t0 = m["t0"]
    raw = m["video"]
    tts = [m["tts"][k] for k in sorted(m["tts"], key=int)]
    inputs, delays = [], []
    ti = 0
    for e in m["events"]:
        at = (e["t"] - t0) / 1000 - TRIM
        if e["type"] == "mic":
            idx = e["url"].rsplit("_", 1)[-1].split(".")[0]
            inputs.append(str(CLIPS / f"worker_{idx}.mp3")); delays.append(at)
        elif e["type"] == "tts":
            inputs.append(tts[ti][1]); delays.append(at); ti += 1
    total = dur(raw) - TRIM
    cmd = ["ffmpeg", "-y", "-ss", str(TRIM), "-i", raw]
    for p in inputs:
        cmd += ["-i", p]
    parts = []
    for i, d in enumerate(delays, start=1):
        ms = max(0, int(d * 1000))
        parts.append(f"[{i}:a]aresample=44100,aformat=channel_layouts=stereo,adelay={ms}|{ms}[a{i}]")
    mix = "".join(f"[a{i}]" for i in range(1, len(inputs) + 1))
    parts.append(f"{mix}amix=inputs={len(inputs)}:normalize=0,apad,atrim=0:{total}[a]")
    mp4 = OUT / "app.mp4"
    cmd += ["-filter_complex", ";".join(parts), "-map", "0:v", "-map", "[a]", "-t", f"{total}", "-r", "30",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", "-c:a", "aac", "-b:a", "160k", str(mp4)]
    run(cmd)
    return mp4


def main():
    asyncio.run(render_cards())
    parts = [card_video("intro"), app_video(), card_video("outro")]
    lst = OUT / "concat.txt"
    lst.write_text("".join(f"file '{p.as_posix()}'\n" for p in parts), encoding="utf-8")
    final = OUT / "bol-register-demo.mp4"
    run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(lst), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20",
         "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", str(final)])
    print(final, round(dur(final), 1), "s")


main()
