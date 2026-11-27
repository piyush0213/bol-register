/* Bol-Register front end: voice capture -> parse -> spoken read-back -> voice confirm -> offline save -> sync */
(function () {
  'use strict';
  const P = window.BolParser;
  const $ = id => document.getElementById(id);
  const KEY = 'bolreg.visits.v1';

  const ui = {
    mic: $('mic'), state: $('state'), prompt: $('prompt'), hint: $('hint'), level: $('level').firstElementChild,
    transcriptBox: $('transcriptBox'), transcript: $('transcript'), review: $('review'), fields: $('fields'),
    flags: $('flags'), readback: $('readback'), riskPill: $('riskPill'), visits: $('visits'), due: $('due'),
    empty: $('empty'), dueEmpty: $('dueEmpty'), count: $('count'), netBadge: $('netBadge'), sttBadge: $('sttBadge')
  };

  let server = { up: false, stt: 'off' };
  let mode = 'idle';          // idle | report | confirm | busy
  let draft = null;
  let rec = null;             // active recorder handle

  // ------------------------------------------------------------ storage
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch (e) { return []; } };
  const save = list => localStorage.setItem(KEY, JSON.stringify(list));

  // ------------------------------------------------------------ server status
  async function checkServer() {
    try {
      const r = await fetch('api/health', { cache: 'no-store' });
      const j = await r.json();
      server = { up: true, stt: j.stt.state };
    } catch (e) {
      server = { up: false, stt: 'off' };
    }
    const browserSR = !!(window.SpeechRecognition || window.webkitSpeechRecognition);
    ui.netBadge.textContent = server.up ? '● सर्वर जुड़ा' : '○ ऑफ़लाइन';
    ui.netBadge.className = 'badge ' + (server.up ? 'ok' : 'warn');
    const stt = sttEngine();
    ui.sttBadge.textContent = stt === 'server' ? '🎙 ऑफ़लाइन Whisper' : stt === 'browser' ? '🎙 फ़ोन की आवाज़-पहचान'
      : server.stt === 'loading' ? '⏳ आवाज़ मॉडल लोड हो रहा' : '⌨ टाइप मोड';
    ui.sttBadge.className = 'badge ' + (stt === 'none' ? 'warn' : 'ok');
    if (stt === 'none') $('typeBox').open = true;
    return browserSR;
  }
  function sttEngine() {
    if (server.up && server.stt === 'ready') return 'server';
    if (window.SpeechRecognition || window.webkitSpeechRecognition) return 'browser';
    return 'none';
  }

  // ------------------------------------------------------------ speech out
  let hiVoice = null;
  function pickVoice() {
    const vs = (window.speechSynthesis && speechSynthesis.getVoices()) || [];
    hiVoice = vs.find(v => /hi[-_]IN/i.test(v.lang)) || vs.find(v => /^hi/i.test(v.lang)) || null;
  }
  if (window.speechSynthesis) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
  function speak(text) {
    return new Promise(resolve => {
      if (!window.speechSynthesis) return resolve();
      try {
        speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = 'hi-IN'; u.rate = 0.95;
        if (hiVoice) u.voice = hiVoice;
        const done = () => { clearTimeout(to); resolve(); };
        const to = setTimeout(done, Math.min(60000, 4000 + text.length * 110));
        u.onend = done; u.onerror = done;
        speechSynthesis.speak(u);
      } catch (e) { resolve(); }
    });
  }
  function beep(f) {
    try {
      const ac = new (window.AudioContext || window.webkitAudioContext)();
      const o = ac.createOscillator(), g = ac.createGain();
      o.frequency.value = f || 880; g.gain.value = 0.08;
      o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.12);
      setTimeout(() => ac.close(), 300);
    } catch (e) { /* ignore */ }
  }

  // ------------------------------------------------------------ speech in
  /** Record with auto-stop on silence; resolves to transcript text. */
  async function listen(kind) {
    const engine = sttEngine();
    if (engine === 'browser') return listenBrowser();
    if (engine === 'none') throw new Error('no-stt');
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
    const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = [];
    mr.ondataavailable = e => e.data.size && chunks.push(e.data);
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    const src = ac.createMediaStreamSource(stream);
    const an = ac.createAnalyser(); an.fftSize = 1024; src.connect(an);
    const buf = new Uint8Array(an.fftSize);
    const silenceMs = kind === 'confirm' ? 1100 : 1700;
    const maxMs = kind === 'confirm' ? 8000 : 35000;
    let heard = false, lastLoud = performance.now();
    const t0 = performance.now();

    const stopped = new Promise(res => { mr.onstop = res; });
    rec = { stop: () => mr.state === 'recording' && mr.stop() };
    mr.start(250);
    (function tick() {
      if (mr.state !== 'recording') return;
      an.getByteTimeDomainData(buf);
      let sum = 0; for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
      const rms = Math.sqrt(sum / buf.length);
      ui.level.style.width = Math.min(100, rms * 600) + '%';
      const now = performance.now();
      if (rms > 0.02) { heard = true; lastLoud = now; }
      if ((heard && now - lastLoud > silenceMs) || now - t0 > maxMs || (!heard && now - t0 > 7000)) return mr.stop();
      requestAnimationFrame(tick);
    })();
    await stopped;
    rec = null;
    stream.getTracks().forEach(t => t.stop()); ac.close(); ui.level.style.width = '0%';
    if (!heard) return '';
    setState('busy', 'समझ रहे हैं… · Transcribing');
    const blob = new Blob(chunks, { type: mr.mimeType || 'audio/webm' });
    const fd = new FormData(); fd.append('audio', blob, 'speech.webm'); fd.append('kind', kind);
    const r = await fetch('api/transcribe', { method: 'POST', body: fd });
    if (!r.ok) throw new Error('stt ' + r.status);
    return (await r.json()).text || '';
  }

  function listenBrowser() {
    return new Promise((resolve, reject) => {
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      const sr = new SR();
      sr.lang = 'hi-IN'; sr.interimResults = true; sr.continuous = false; sr.maxAlternatives = 1;
      let finalText = '';
      sr.onresult = e => {
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          if (e.results[i].isFinal) finalText += e.results[i][0].transcript + ' ';
          else interim += e.results[i][0].transcript;
        }
        showTranscript((finalText + interim).trim());
        ui.level.style.width = '60%';
      };
      sr.onerror = e => (e.error === 'no-speech' ? resolve('') : reject(new Error(e.error)));
      sr.onend = () => { rec = null; ui.level.style.width = '0%'; resolve(finalText.trim()); };
      rec = { stop: () => sr.stop() };
      sr.start();
    });
  }

  // ------------------------------------------------------------ flow
  function setState(m, text) {
    mode = m;
    ui.state.textContent = text;
    ui.mic.classList.toggle('live', m === 'report' || m === 'confirm');
    ui.mic.classList.toggle('busy', m === 'busy');
    document.body.dataset.mode = m;
  }
  function showTranscript(t) {
    ui.transcriptBox.classList.toggle('hidden', !t);
    ui.transcript.textContent = t;
  }

  async function startReport() {
    try {
      beep(880);
      setState('report', 'सुन रहे हैं… बोलिए · Listening');
      showTranscript('');
      const text = await listen('report');
      if (!text) { setState('idle', 'कुछ सुनाई नहीं दिया, फिर से माइक दबाइए'); return; }
      handleReport(text);
    } catch (e) { fail(e); }
  }

  function handleReport(text) {
    showTranscript(text);
    draft = P.parseVisit(text);
    draft.id = 'v_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    draft.createdAt = new Date().toISOString();
    reviewDraft();
  }

  async function reviewDraft() {
    renderDraft();
    const line = P.readback(draft);
    ui.readback.textContent = line;
    setState('busy', 'पढ़कर सुना रहे हैं… · Reading back');
    await speak(line);
    if (mode !== 'busy' || !draft) return;
    awaitConfirm();
  }

  async function awaitConfirm() {
    if (sttEngine() === 'none') { setState('idle', 'हाँ दबाकर सेव करें'); return; }
    try {
      beep(660);
      setState('confirm', '“हाँ” बोलिए या बदलाव बताइए · Say haan or correct');
      const reply = await listen('confirm');
      if (!draft) return;
      if (!reply) { setState('idle', 'बटन से सेव करें या 🎙 बदलाव बोलें'); return; }
      handleReply(reply);
    } catch (e) { fail(e); }
  }

  function handleReply(reply) {
    const it = P.intent(reply);
    if (it === 'confirm') return commit();
    if (it === 'reject') { discard('रद्द किया। माइक दबाकर फिर से बोलिए।'); return; }
    const corr = P.parseVisit(reply);
    draft = Object.assign(P.mergeCorrection(draft, corr), { id: draft.id, createdAt: draft.createdAt });
    showTranscript(draft.transcript);
    reviewDraft();
  }

  async function commit() {
    if (!draft) return;
    const list = load();
    draft.synced = false;
    list.unshift(draft);
    save(list);
    const name = draft.name || 'विज़िट';
    draft = null;
    ui.review.classList.add('hidden');
    render();
    beep(1040);
    setState('idle', '✓ सेव हो गया · Saved');
    speak(name + ' की विज़िट सेव हो गई।');
    sync();
  }

  function discard(msg) {
    draft = null;
    if (rec) rec.stop();
    if (window.speechSynthesis) speechSynthesis.cancel();
    ui.review.classList.add('hidden');
    setState('idle', msg || 'रद्द किया · Discarded');
  }

  function fail(e) {
    console.error(e);
    const m = String(e && e.message || e);
    if (/no-stt/.test(m)) { $('typeBox').open = true; setState('idle', 'इस फ़ोन पर आवाज़-पहचान नहीं है, टाइप करें'); return; }
    if (/Permission|NotAllowed|not-allowed/i.test(m)) { setState('idle', 'माइक की अनुमति दें · Allow microphone'); return; }
    setState('idle', 'दिक्कत आई, फिर से कोशिश करें · ' + m);
  }

  // ------------------------------------------------------------ render
  const LABELS = {
    name: 'नाम · Name', husband: 'पति · Husband', age: 'उम्र · Age', visitType: 'विज़िट · Visit',
    pregnancyMonth: 'महीना · Month', childAgeMonths: 'बच्चे की उम्र (माह)', weightKg: 'वजन · Weight',
    bp: 'बीपी · BP', hb: 'हीमोग्लोबिन · Hb', ifa: 'आयरन गोली · IFA', calcium: 'कैल्शियम', vaccines: 'टीके · Vaccines',
    dangerSigns: 'खतरे के लक्षण', referred: 'रेफर', nextVisit: 'अगली विज़िट · Next'
  };
  function fmt(k, v) {
    if (k === 'bp') return v.sys + '/' + v.dia + ' mmHg';
    if (k === 'weightKg') return v + ' kg';
    if (k === 'hb') return v + ' g/dL';
    if (k === 'visitType') return P.TYPE_HI[v] + ' (' + v + ')';
    if (k === 'nextVisit') return P.hiDate(v) + ' · ' + v;
    if (k === 'ifa') return 'हाँ' + (draft && draft.ifaCount ? ' · ' + draft.ifaCount : '');
    if (typeof v === 'boolean') return v ? 'हाँ' : 'नहीं';
    if (Array.isArray(v)) return v.join(', ');
    return String(v);
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

  function renderDraft() {
    ui.review.classList.remove('hidden');
    const rows = Object.keys(LABELS).map(k => {
      const missing = draft.missing.includes(k);
      if (draft[k] == null && !missing) return '';
      return `<div class="${missing ? 'miss' : ''}"><dt>${LABELS[k]}</dt><dd>${missing ? 'नहीं मिला · missing' : esc(fmt(k, draft[k]))}</dd></div>`;
    }).join('');
    ui.fields.innerHTML = rows;
    ui.flags.innerHTML = draft.flags.map(f => `<li class="${f.level}">⚠ ${esc(f.hi)} · ${esc(f.en)}</li>`).join('');
    ui.riskPill.textContent = { high: 'हाई रिस्क · High risk', medium: 'ध्यान दें · Watch', normal: 'सामान्य · Normal' }[draft.risk];
    ui.riskPill.className = 'pill ' + draft.risk;
    ui.review.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function render() {
    const list = load();
    const todayStr = new Date().toISOString().slice(0, 10);
    const today = list.filter(v => (v.createdAt || '').slice(0, 10) === todayStr);
    ui.count.textContent = today.length;
    ui.empty.classList.toggle('hidden', today.length > 0);
    ui.visits.innerHTML = today.map(v => `
      <li class="visit ${v.risk}">
        <div><b>${esc(v.name || '—')}</b> <small>${v.visitType ? esc(P.TYPE_HI[v.visitType]) : ''}</small></div>
        <div class="meta">${[v.weightKg != null ? v.weightKg + ' kg' : '', v.bp ? 'BP ' + v.bp.sys + '/' + v.bp.dia : '', v.hb != null ? 'Hb ' + v.hb : '', v.vaccines ? v.vaccines.join(', ') : ''].filter(Boolean).join(' · ')}</div>
        <div class="tags">${v.risk !== 'normal' ? `<span class="pill ${v.risk}">${v.risk === 'high' ? 'हाई रिस्क' : 'ध्यान दें'}</span>` : ''}<span class="sync ${v.synced ? 'y' : 'n'}">${v.synced ? '✓ सिंक' : '⏳ फ़ोन में'}</span></div>
      </li>`).join('');
    const due = list.filter(v => v.nextVisit).sort((a, b) => a.nextVisit.localeCompare(b.nextVisit)).slice(0, 8);
    ui.dueEmpty.classList.toggle('hidden', due.length > 0);
    ui.due.innerHTML = due.map(v => `<li class="visit ${v.risk}"><div><b>${esc(v.name || '—')}</b> <small>${v.visitType ? esc(P.TYPE_HI[v.visitType]) : ''}</small></div><div class="meta">${esc(P.hiDate(v.nextVisit))}</div></li>`).join('');
  }

  async function sync() {
    const list = load();
    const pending = list.filter(v => !v.synced);
    if (!pending.length || !server.up) return;
    try {
      const r = await fetch('api/visits/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visits: pending }) });
      if (!r.ok) throw new Error(r.status);
      const ids = new Set((await r.json()).synced);
      save(load().map(v => (ids.has(v.id) ? Object.assign(v, { synced: true }) : v)));
      render();
    } catch (e) { console.warn('sync failed, will retry', e); }
  }

  // ------------------------------------------------------------ events
  ui.mic.addEventListener('click', () => {
    if (mode === 'report' || mode === 'confirm') { if (rec) rec.stop(); return; }
    if (mode === 'busy') return;
    if (draft) { discard(); }
    startReport();
  });
  $('confirmBtn').addEventListener('click', () => { if (rec) rec.stop(); if (window.speechSynthesis) speechSynthesis.cancel(); commit(); });
  $('discardBtn').addEventListener('click', () => discard());
  $('correctBtn').addEventListener('click', () => { if (rec) rec.stop(); if (window.speechSynthesis) speechSynthesis.cancel(); setTimeout(awaitConfirm, 150); });
  $('typedGo').addEventListener('click', () => {
    const t = $('typed').value.trim(); if (!t) return;
    $('typed').value = '';
    if (draft) handleReply(t); else handleReport(t);
  });
  $('syncBtn').addEventListener('click', async () => { await checkServer(); await sync(); });
  window.addEventListener('online', () => checkServer().then(sync));
  // Without a server (static hosting / offline), export CSV from the phone itself.
  $('csvBtn').addEventListener('click', e => {
    if (server.up) return;
    e.preventDefault();
    const cols = ['createdAt', 'name', 'visitType', 'pregnancyMonth', 'weightKg', 'bp', 'hb', 'ifa', 'vaccines', 'dangerSigns', 'referred', 'risk', 'nextVisit', 'transcript'];
    const cell = v => '"' + String(v == null ? '' : v && v.sys ? v.sys + '/' + v.dia : Array.isArray(v) ? v.join('; ') : v).replace(/"/g, '""') + '"';
    const csv = '﻿' + cols.join(',') + '\n' + load().map(v => cols.map(c => cell(v[c])).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = 'bol-register-visits.csv'; a.click();
  });

  // expose a tiny hook for automated tests
  window.BolApp = { handleReport, handleReply, load, state: () => ({ mode, draft }) };

  checkServer().then(() => { render(); sync(); });
  setInterval(() => { if (server.stt !== 'ready') checkServer(); }, 5000);
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
