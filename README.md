# बोल-रजिस्टर · Bol-Register

**A voice-first visit register for India's ASHA health workers.**
Speak the home visit once, in Hindi. Bol-Register fills the record, reads it back, and saves it when you say **“हाँ”**.

> Build for Bharat (Scaler × Wispr Flow) · Round 2 · Theme: **Healthcare access**

![Bol-Register main screen](docs/screenshot.png)

## The problem

India has about 1 million ASHAs (Accredited Social Health Activists). After a day of home visits to pregnant women, new mothers and infants, an ASHA copies every visit into paper registers and then types it again into a phone portal, often late at night. These are small forms with lots of numbers (weight, BP, haemoglobin, IFA tablets, vaccines, next-visit date). Typing Devanagari on a budget phone is slow and error-prone, so entries are late, incomplete or wrong. High-risk mothers can be missed.

## What Bol-Register does (the one core flow)

1. **Tap the mic and speak the visit** in natural Hindi, Hinglish or English:
   *“सुनीता देवी के घर गई, सात महीने की गर्भवती है, वजन बावन किलो, बीपी एक सौ बीस बटा अस्सी, हीमोग्लोबिन नौ पॉइंट पांच, आयरन की तीस गोली दी, अगली विज़िट पंद्रह दिन बाद।”*
2. **Speech → text on-premise** with open-source Whisper (`faster-whisper`, CPU, `small` model). No cloud, no API key.
3. **Text → structured record** on the device (`web/parser.js`): beneficiary name, visit type (ANC / PNC / HBNC / Immunization), pregnancy month, weight, BP, Hb, IFA count, calcium, vaccines, danger signs, referral and next-visit date. It understands spoken Hindi numbers (*एक सौ बीस बटा अस्सी → 120/80*, *साढ़े छह → 6.5*) and common speech-recognition slips (*गर → घर*, *बतासो → बटा सौ*).
4. **Instant risk check**: high BP (≥140/90), anaemia / severe anaemia (Hb < 11 / < 7), danger signs (bleeding, swelling, severe headache, blurred vision, fits, reduced foetal movement…) and low maternal weight.
5. **Spoken read-back.** The app reads the record aloud in Hindi and lists anything missing.
6. **Voice confirmation**: say **“हाँ”** to save, **“नहीं”** to discard, or just speak a correction (*“वजन पचपन किलो”*). Only that field changes, and only that field is read back.
7. **Offline-first save**: saved on the phone first (works with no network), then synced to the server. Also shows today's visits and upcoming visits, with **CSV export** in register column order.

A typing box is there only as an accessibility fallback; the main flow needs no typing.

## Run it

```bash
git clone https://github.com/piyush0213/bol-register
cd bol-register
docker compose up --build
```

Open **http://localhost:8000**. The main screen loads right away, **with no `.env` file and no keys**.

- On first start the server downloads the open-source Whisper `small` model once (~480 MB) into a Docker volume. The badge shows *“आवाज़ मॉडल लोड हो रहा”* until it is ready. Meanwhile the app uses the browser's own speech recognition where available (Chrome/Edge), or the typing fallback.
- The microphone needs `localhost` or HTTPS (browser rule).
- Lower-memory machine? `WHISPER_MODEL=base docker compose up`.

### Environment variables (all optional)

See [`.env.example`](.env.example).

| Variable | Default | Meaning |
|---|---|---|
| `STT_ENGINE` | `whisper` | `whisper` = on-premise speech recognition; `off` = browser speech recognition / typing only |
| `WHISPER_MODEL` | `small` | `tiny`, `base`, `small`, `medium` |
| `WHISPER_THREADS` | `4` | CPU threads for transcription |

## Architecture

```
Phone browser (PWA, works offline)                 Server (Docker, CPU only)
┌──────────────────────────────────────┐           ┌──────────────────────────────┐
│ 🎙 MediaRecorder + silence detection │──audio──▶ │ POST /api/transcribe         │
│                                      │◀──text─── │   faster-whisper (hi), int8  │
│ parser.js  text → visit fields       │           │                              │
│ risk rules, Hindi read-back (TTS)    │           │ POST /api/visits/sync        │
│ voice confirm / correct              │──visits─▶ │   SQLite (volume /data)      │
│ localStorage queue (offline first)   │           │ GET  /api/visits.csv         │
└──────────────────────────────────────┘           └──────────────────────────────┘
```

- **Frontend:** plain HTML/CSS/JS, no build step, service worker for an offline shell.
- **Backend:** Python, FastAPI, faster-whisper, SQLite.
- **Fallbacks:** if the server's model is not ready or the server can't be reached, the app uses the browser's Web Speech API (`hi-IN`). If that isn't available either, it uses typing. Visits stay on the phone until sync succeeds.

## Tests

```bash
node tests/parser.test.js        # 13 parser tests, including real Whisper outputs
```

`demo/record_demo.py` is an end-to-end test that also records the demo video. It plays Hindi voice clips into the browser microphone (`getUserMedia`) and drives the real pipeline: recording, `/api/transcribe`, parsing, read-back, voice confirmation, save and sync. Then it checks the saved records.

## Project layout

```
server/main.py        FastAPI: speech-to-text, sync, CSV export, serves web/
web/index.html        UI (Hindi-first, bilingual labels)
web/app.js            voice flow: listen → parse → read back → confirm → save → sync
web/parser.js         Hindi/Hinglish visit parser + risk rules (runs on device)
web/sw.js             offline shell
tests/                parser tests
demo/                 end-to-end recorder + video builder
docs/                 pitch deck (PDF) and screenshot
```

## Limits (honest)

- Prototype: one core flow (record a home visit). No login, no multi-user ANM dashboard yet, and no direct push to RCH/ANMOL portals (CSV export is the bridge).
- Speech recognition is Whisper `small` on CPU, about 3 to 8 s per visit on a laptop. Accuracy drops with heavy background noise and strong dialects. The read-back + confirm step exists so mistakes are caught before saving.
- Rule-based parser: tuned for Hindi/Hinglish ANC, PNC and immunization visits. Other languages are next.

## License

MIT
