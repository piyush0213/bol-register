/*
 * Bol-Register visit parser.
 * Turns one spoken Hindi / Hinglish / English visit report into structured
 * register fields. Runs fully on-device (browser or Node) - no network, no keys.
 */
(function (root) {
  'use strict';

  const NUM_WORDS = 'शून्य एक दो तीन चार पांच छह सात आठ नौ दस ग्यारह बारह तेरह चौदह पंद्रह सोलह सत्रह अठारह उन्नीस बीस इक्कीस बाईस तेईस चौबीस पच्चीस छब्बीस सत्ताईस अट्ठाईस उनतीस तीस इकतीस बत्तीस तैंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस उनतालीस चालीस इकतालीस बयालीस तैंतालीस चवालीस पैंतालीस छियालीस सैंतालीस अड़तालीस उनचास पचास इक्यावन बावन तिरपन चौवन पचपन छप्पन सत्तावन अट्ठावन उनसठ साठ इकसठ बासठ तिरसठ चौंसठ पैंसठ छियासठ सड़सठ अड़सठ उनहत्तर सत्तर इकहत्तर बहत्तर तिहत्तर चौहत्तर पचहत्तर छिहत्तर सतहत्तर अठहत्तर उन्यासी अस्सी इक्यासी बयासी तिरासी चौरासी पचासी छियासी सत्तासी अट्ठासी नवासी नब्बे इक्यानवे बानवे तिरानवे चौरानवे पचानवे छियानवे सत्तानवे अट्ठानवे निन्यानवे'.split(' ');

  // Common spoken / ASR spelling variants -> value
  const EXTRA_NUMS = {
    'छः': 6, 'छे': 6, 'छै': 6, 'सत्रा': 17, 'अठारा': 18, 'भावन': 52, 'बावान': 52, 'पचपन': 55,
    'चोवन': 54, 'चव्वन': 54, 'इक्यावन': 51, 'इकावन': 51, 'तिरेपन': 53, 'उन्नासी': 79,
    'नवें': 9, 'नो': 9, 'नौं': 9, 'पहला': 1, 'पहले': 1, 'दूसरा': 2, 'तीसरा': 3, 'चौथा': 4, 'पांचवां': 5, 'पांचवा': 5,
    'छठा': 6, 'सातवां': 7, 'सातवा': 7, 'आठवां': 8, 'आठवा': 8, 'नौवां': 9, 'नौवा': 9,
    // romanised Hinglish
    ek: 1, do: 2, teen: 3, char: 4, chaar: 4, panch: 5, paanch: 5, chhe: 6, che: 6, saat: 7, sat: 7,
    aath: 8, aat: 8, nau: 9, das: 10, gyarah: 11, barah: 12, terah: 13, chaudah: 14, pandrah: 15,
    solah: 16, satrah: 17, atharah: 18, unnis: 19, bees: 20, pachees: 25, tees: 30, chalis: 40,
    pachas: 50, bawan: 52, baawan: 52, saath: 60, sattar: 70, assi: 80, nabbe: 90,
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
    seventy: 70, eighty: 80, ninety: 90
  };
  const HUNDRED = new Set(['सौ', 'sau', 'hundred']);
  const POINT = new Set(['पॉइंट', 'प्वाइंट', 'पोइंट', 'पाइंट', 'पॉईंट', 'दशमलव', 'point', 'pt']);
  const BY = new Set(['बटा', 'बट्टा', 'बता', 'बत्ता', 'by', 'बाय', 'बाई', 'upon', 'ऊपर', 'over', 'batta', 'bata']);
  const FRACT = { 'साढ़े': 0.5, 'साढे': 0.5, 'sadhe': 0.5, 'saadhe': 0.5 };
  const SPECIAL = { 'डेढ़': 1.5, 'डेढ': 1.5, 'ढाई': 2.5, 'dedh': 1.5, 'dhai': 2.5 };

  function norm(w) {
    // strip nukta, chandrabindu -> anusvara, half-nasal (न्द/म्ब) -> anusvara
    return w.normalize('NFC').replace(/़/g, '').replace(/ँ/g, 'ं')
      .replace(/[नणङ]्(?=[कखगघचछजझटठडढतथदध])/g, 'ं')
      .replace(/म्(?=[पफबभ])/g, 'ं').toLowerCase();
  }
  const NUM_MAP = {};
  NUM_WORDS.forEach((w, i) => { NUM_MAP[norm(w)] = i; });
  Object.keys(EXTRA_NUMS).forEach(k => { NUM_MAP[norm(k)] = EXTRA_NUMS[k]; });

  const DEV_DIGITS = '०१२३४५६७८९';
  function asciiDigits(s) {
    return s.replace(/[०-९]/g, d => String(DEV_DIGITS.indexOf(d)));
  }

  function numOf(tok) {
    if (tok == null) return null;
    const t = norm(tok);
    if (/^\d+(\.\d+)?$/.test(t)) return parseFloat(t);
    if (t in NUM_MAP) return NUM_MAP[t];
    if (t in SPECIAL) return SPECIAL[t];
    return null;
  }

  /** Replace spoken number words with digits: "एक सौ बीस बटा अस्सी" -> "120/80" */
  function numerify(text) {
    let s = asciiDigits(text)
      .replace(/[,।|!?;:"“”()]/g, ' $& ')
      .replace(/(\d)\s*\.\s*(\d)/g, '$1.$2')
      .replace(/(\d)(किलो|kg|केजी)/gi, '$1 $2')
      .replace(/ब[टत]्?[टत]?ा\s*स[ौो]/g, 'बटा सौ');   // ASR glues "बटा सौ" -> "बतासो"
    const toks = s.split(/\s+/).filter(Boolean);
    const out = [];
    let i = 0;
    while (i < toks.length) {
      const t = norm(toks[i]);
      // साढ़े नौ -> 9.5
      if (t in FRACT && numOf(toks[i + 1]) != null) {
        out.push(String(numOf(toks[i + 1]) + FRACT[t]));
        i += 2; continue;
      }
      let v = numOf(toks[i]);
      if (v == null && HUNDRED.has(t)) v = 100, i -= 0; // bare "सौ"
      if (v != null) {
        let j = i + 1;
        if (!HUNDRED.has(t) && HUNDRED.has(norm(toks[j] || ''))) {
          v = v * 100; j++;
          const rest = numOf(toks[j]);
          if (rest != null && rest < 100) { v += rest; j++; }
        } else if (HUNDRED.has(t)) {
          const rest = numOf(toks[j]);
          if (rest != null && rest < 100) { v += rest; j++; }
        }
        // decimal: 9 point 5
        if (POINT.has(norm(toks[j] || '')) && numOf(toks[j + 1]) != null) {
          v = parseFloat(v + '.' + String(numOf(toks[j + 1])).replace('.', ''));
          j += 2;
        }
        out.push(String(v));
        i = j; continue;
      }
      if (BY.has(t) && out.length && /^\d+(\.\d+)?$/.test(out[out.length - 1]) && (numOf(toks[i + 1]) != null || HUNDRED.has(norm(toks[i + 1] || '')))) {
        out[out.length - 1] += '/';
        i++; continue;
      }
      out.push(toks[i]);
      i++;
    }
    // join "120/" + "80"
    return out.join(' ').replace(/(\d)\/\s+(\d)/g, '$1/$2');
  }

  const has = (s, re) => re.test(s);
  const KW = {
    pregnant: /गर्भवती|गर्भ|गरभ|गर्व|प्रेग्नेंट|प्रेगनेंट|pregnant|garbh|गर्भावस्था|पेट से/i,
    pnc: /डिलीवरी|डिलिवरी|प्रसव|delivery|बच्चा हुआ|बच्ची हुई|बेटा हुआ|बेटी हुई|जच्चा/i,
    newborn: /नवजात|newborn|new born|शिशु/i,
    child: /बच्चे|बच्चा|बच्ची|बेटा|बेटी|शिशु|child|baby|बाबा/i,
    vaccine: /टीका|टीके|टीकाकरण|वैक्सीन|vaccine|tika|immuni/i
  };

  const VACCINES = [
    ['BCG', /बीसीजी|बी सी जी|\bbcg\b/i],
    ['OPV', /पोलि|पोलियो|ओपीवी|\bopv\b|polio/i],
    ['Pentavalent', /पेंटा|पेन्टा|penta/i],
    ['Rotavirus', /रोटा|rota/i],
    ['MR (Measles-Rubella)', /खसरा|एमआर|\bmr\b|measles|मीजल्स/i],
    ['Hepatitis B', /हेपेटाइटिस|हेपटाइटिस|hep\s?b|hepatitis/i],
    ['Td', /टीडी|टिटनेस|टेटनस|\btd\b|\btt\b|tetanus/i],
    ['Vitamin A', /विटामिन ए|vitamin a/i]
  ];

  const DANGER = [
    ['Bleeding', /ब्लीडिंग|खून बह|खून आ|bleeding|रक्तस्राव/i],
    ['Fever', /बुखार|fever|bukhar/i],
    ['Swelling', /सूजन|swelling|सुजन|सोजन/i],
    ['Severe headache', /(सिर|सर) ?(दर्द|दर्ध|दरद)|सिर में दर्द|headache/i],
    ['Blurred vision', /धुंधला|blurred/i],
    ['Fits / convulsions', /दौरे|दौरा|झटके|fits|convulsion/i],
    ['Reduced foetal movement', /हलचल कम|हिल नहीं|हिलना कम|movement कम|बच्चा नहीं हिल/i],
    ['Breathing difficulty', /सांस|साँस|breath/i],
    ['Abdominal pain', /पेट में दर्द|pet dard|abdominal pain/i],
    ['Not feeding', /दूध नहीं पी|दूध नहीं पीता|not feeding/i]
  ];

  const FILLER = new Set(['आज', 'मैं', 'में', 'अभी', 'गई', 'गया', 'गयी', 'हम', 'आशा', 'दीदी', 'ने', 'तो', 'पहले', 'और', 'फिर', 'एक', 'श्रीमती', 'today', 'i', 'went', 'to', 'visited', 'visit', 'at', 'the']);

  function cleanName(words) {
    const ws = words.filter(w => w && !FILLER.has(norm(w)) && !/^\d/.test(w));
    if (!ws.length) return null;
    const name = ws.slice(-3).join(' ').replace(/[^\p{L}\p{M}\s.]/gu, '').trim();
    return name.length >= 2 ? name : null;
  }

  function extractName(raw) {
    const t = raw.normalize('NFC').replace(/़/g, '').replace(/ज़/g, 'ज').replace(/[,।]/g, ' , ');
    let m = t.match(/(?:नाम|naam|name)\s*(?:है|hai|is|:)?\s*([^\s,]+(?:\s+(?!है|hai|के|की|का|उम्र|age)[^\s,]+)?)/i);
    if (m) {
      const n = cleanName(m[1].split(/\s+/));
      if (n) return n;
    }
    m = t.match(/([^,]*?)\s+(?:के|की|का|ke|ki|ka)\s+(?:घर|गर|घार|यहां|यहाँ|यहा|ghar|विज\S*|विस\S*|visit|home)/i);
    if (m) {
      const n = cleanName(m[1].trim().split(/\s+/));
      if (n) return n;
    }
    m = t.match(/(?:visited|visit to|went to)\s+([A-Za-z]+(?:\s+[A-Z][a-z]+)?)/i);
    if (m) return cleanName(m[1].split(/\s+/));
    return null;
  }

  function addDays(base, n) {
    const d = new Date(base.getTime());
    d.setDate(d.getDate() + n);
    return d;
  }
  const iso = d => d.toISOString().slice(0, 10);

  function extractNextVisit(s, today) {
    let m = s.match(/(\d+)\s*(दिन|din|days?)\s*(बाद|में|baad|later|me)/i);
    if (m) return iso(addDays(today, parseInt(m[1], 10)));
    m = s.match(/(\d+)\s*(हफ्ते|हफ़्ते|हफ्ता|सप्ताह|hafte|weeks?)\s*(बाद|में|baad|later)?/i);
    if (m && /अगल|next|बाद|baad|later|में/.test(s.slice(Math.max(0, m.index - 12), m.index + m[0].length + 6)))
      return iso(addDays(today, 7 * parseInt(m[1], 10)));
    if (/अगले हफ्ते|अगले हफ़्ते|अगले सप्ताह|next week|agle hafte/i.test(s)) return iso(addDays(today, 7));
    if (/अगले महीने|next month|agle mahine/i.test(s)) return iso(addDays(today, 30));
    if (/परसों/.test(s)) return iso(addDays(today, 2));
    if (/(^|\s)कल(\s|$).{0,12}(आना|आऊंगी|फिर|आएंगी|आउंगी)|(अगली|next).{0,20}(^|\s)कल(\s|$)|kal (phir|aaungi)/i.test(s)) return iso(addDays(today, 1));
    m = s.match(/(\d+)\s*(महीने|महीना|mahine|months?)\s*(बाद|baad|later)/i);
    if (m) return iso(addDays(today, 30 * parseInt(m[1], 10)));
    m = s.match(/(\d{1,2})\s*(तारीख|tarikh|tareekh)/i);
    if (m) {
      const day = parseInt(m[1], 10);
      if (day >= 1 && day <= 31) {
        let d = new Date(today.getFullYear(), today.getMonth(), day, 12);
        if (d < today) d = new Date(today.getFullYear(), today.getMonth() + 1, day, 12);
        return iso(d);
      }
    }
    return null;
  }

  /**
   * parseVisit(text, {today}) -> { fields..., flags[], risk, missing[] }
   * Fields present only when heard.
   */
  function parseVisit(rawText, opts) {
    opts = opts || {};
    const today = opts.today ? new Date(opts.today) : new Date();
    const raw = (rawText || '').trim();
    const s = numerify(raw).replace(/h\s*e\s*m\s*o\s*-?\s*g\s*l\s*o\s*b\s*i\s*n/ig, 'hemoglobin');
    const r = { transcript: raw };

    const name = extractName(raw);
    if (name) r.name = name;

    const husband = s.match(/(?:पति|husband|pati)\s*(?:का नाम|ka naam|name)?\s*(?:है)?\s*([^\s,।\d]+(?:\s+[^\s,।\d]+)?)/i);
    if (husband) {
      const h = cleanName(husband[1].split(/\s+/).filter(w => !/^(है|hai|जी)$/.test(w)));
      if (h) r.husband = h;
    }

    const age = s.match(/(?:उम्र|उमर|age|umar)\s*(?:है)?\s*(\d{2})|(\d{2})\s*(?:साल|वर्ष|years?|sal)\s*(?:की|के|का|उम्र|old)/i);
    if (age) r.age = parseInt(age[1] || age[2], 10);

    // Visit type
    if (has(s, KW.pnc)) r.visitType = 'PNC';
    else if (has(s, KW.pregnant)) r.visitType = 'ANC';
    else if (has(s, KW.newborn)) r.visitType = 'HBNC';
    else if (has(s, KW.vaccine) || VACCINES.some(v => v[1].test(s))) r.visitType = 'Immunization';

    // Pregnancy month
    const mo = s.match(/(\d{1,2})\s*(?:वें|वां|वा|वीं|th)?\s*(?:महीने|महीना|महिने|माह|month|mahine|mahina)/i);
    if (mo && (r.visitType === 'ANC' || has(s, KW.pregnant))) {
      const v = parseInt(mo[1], 10);
      if (v >= 1 && v <= 10) r.pregnancyMonth = v;
    } else if (mo && r.visitType !== 'ANC') {
      const v = parseInt(mo[1], 10);
      if (has(s, KW.child) && v <= 60) r.childAgeMonths = v;
    }

    // Blood pressure
    let bp = s.match(/(?:bp|बीपी|बी पी|बी\.पी\.|ब्लड प्रेशर|blood pressure|प्रेशर)\D{0,12}?(\d{2,3})\s*[\/\-]\s*(\d{2,3})/i)
      || s.match(/\b(\d{2,3})\s*\/\s*(\d{2,3})\b/);
    if (bp) {
      const sys = parseInt(bp[1], 10), dia = parseInt(bp[2], 10);
      if (sys >= 70 && sys <= 230 && dia >= 40 && dia <= 150) r.bp = { sys, dia };
    }

    // Weight
    let wt = s.match(/(?:वजन|वज़न|वेट|weight|wajan|vajan|भार)\D{0,14}?(\d{1,3}(?:\.\d+)?)/i)
      || s.match(/(\d{1,3}(?:\.\d+)?)\s*(?:किलो|kg|केजी|किलोग्राम|kilo)/i);
    if (wt) {
      const v = parseFloat(wt[1]);
      if (v > 0.5 && v < 150) r.weightKg = v;
    }

    // Haemoglobin
    const hb = s.match(/(?:हीमोग्लोबिन|हिमोग्लोबिन|हीमोग्लोबीन|हीमो|hemoglobin|haemoglobin|\bhb\b|एचबी|एच बी)\D{0,12}?(\d{1,2}(?:\.\d+)?)/i);
    if (hb) {
      const v = parseFloat(hb[1]);
      if (v >= 3 && v <= 20) r.hb = v;
    }

    // IFA / calcium
    if (/आयरन|आइरन|अईरन|ऐरन|आयरन|iron|\bifa\b|फोलिक|folic|लाल गोली/i.test(s)) {
      r.ifa = true;
      const c = s.match(/(\d{1,3})\s*(?:आयरन|आइरन|iron)?\s*(?:की)?\s*(?:गोली|गोलियां|गोलियाँ|tablet|tablets|goli)/i);
      if (c) r.ifaCount = parseInt(c[1], 10);
    }
    if (/कैल्शियम|कैल्सियम|calcium/i.test(s)) r.calcium = true;

    const vax = VACCINES.filter(v => v[1].test(s)).map(v => v[0]);
    if (vax.length) r.vaccines = vax;

    const danger = DANGER.filter(d => d[1].test(s)).map(d => d[0]);
    // "बुखार नहीं" should not count
    r.dangerSigns = danger.filter(d => {
      const re = DANGER.find(x => x[0] === d)[1];
      const m = s.match(re);
      if (!m) return false;
      const after = s.slice(m.index + m[0].length, m.index + m[0].length + 12);
      return !/^\s*(नहीं|नही|nahi|no|कोई नहीं)/i.test(after) && !/कोई\s*$/.test(s.slice(Math.max(0, m.index - 6), m.index));
    });
    if (!r.dangerSigns.length) delete r.dangerSigns;

    if (/रेफर|रिफर|refer|अस्पताल भेज|पीएचसी भेज|phc भेज|hospital भेज/i.test(s)) r.referred = true;

    const nv = extractNextVisit(s, today);
    if (nv) r.nextVisit = nv;

    return assess(r);
  }

  function assess(r) {
    const flags = [];
    if (r.bp && (r.bp.sys >= 140 || r.bp.dia >= 90)) flags.push({ level: 'high', code: 'HIGH_BP', hi: 'बीपी ज़्यादा है', en: 'High BP' });
    if (r.hb != null) {
      if (r.hb < 7) flags.push({ level: 'high', code: 'SEVERE_ANAEMIA', hi: 'गंभीर खून की कमी', en: 'Severe anaemia' });
      else if (r.hb < 11) flags.push({ level: 'medium', code: 'ANAEMIA', hi: 'खून की कमी', en: 'Anaemia' });
    }
    if (r.dangerSigns) r.dangerSigns.forEach(d => flags.push({ level: 'high', code: 'DANGER', hi: 'खतरे का लक्षण: ' + d, en: 'Danger sign: ' + d }));
    if (r.visitType === 'ANC' && r.weightKg && r.weightKg < 40) flags.push({ level: 'medium', code: 'LOW_WEIGHT', hi: 'वजन कम है', en: 'Low maternal weight' });
    r.flags = flags;
    r.risk = flags.some(f => f.level === 'high') ? 'high' : flags.length ? 'medium' : 'normal';

    const need = { ANC: ['name', 'weightKg', 'bp', 'hb'], PNC: ['name', 'bp'], HBNC: ['name', 'weightKg'], Immunization: ['name', 'vaccines'] };
    r.missing = (need[r.visitType] || ['name', 'visitType']).filter(k => r[k] == null);
    return r;
  }

  /** Merge a spoken correction into an existing record (only fields heard). */
  function mergeCorrection(prev, corr) {
    const keep = ['transcript'];
    const out = Object.assign({}, prev);
    const changed = [];
    Object.keys(corr).forEach(k => {
      if (keep.includes(k) || ['flags', 'risk', 'missing', 'changed', 'visitType'].includes(k)) return;
      if (k === 'name' && !/नाम|naam|name/i.test(corr.transcript)) return;
      out[k] = corr[k];
      changed.push(k);
    });
    out.changed = changed;
    out.transcript = (prev.transcript || '') + ' | सुधार: ' + corr.transcript;
    return assess(out);
  }

  /** Classify a short reply during confirmation. */
  function intent(text) {
    const t = norm((text || '').replace(/[.,!?।]/g, ' ')).trim();
    const words = t.split(/\s+/).filter(Boolean);
    if (/^(नहीं|नही|नहि|ना|गलत|no|nahi|nahin|galat|cancel|रद्द|दोबारा|फिर से)\b/.test(t) || (words.length <= 3 && /नहीं|नही|गलत|nahi|wrong/.test(t)))
      return 'reject';
    if (words.length <= 5 && /(हां|^हा(\s|$)|हाँ|हान|^आं|^आ$|^हं|^हम्म|जी हां|सही|ठीक|सेव|save|yes|haan|han\b|haa|ok|okay|ओके|बिल्कुल|बढ़िया|सब सही|हो गया)/.test(t))
      return 'confirm';
    return 'correction';
  }

  const MONTHS_HI = ['जनवरी', 'फ़रवरी', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर'];
  function hiDate(isoStr) {
    const d = new Date(isoStr + 'T12:00:00');
    return d.getDate() + ' ' + MONTHS_HI[d.getMonth()];
  }
  const TYPE_HI = { ANC: 'गर्भावस्था जांच', PNC: 'प्रसव के बाद जांच', HBNC: 'नवजात देखभाल', Immunization: 'टीकाकरण' };

  /** Hindi sentence read back to the worker before saving. */
  function readback(r) {
    // After a spoken correction, confirm only what changed.
    if (r.changed && r.changed.length) {
      const full = readback(Object.assign({}, r, { changed: null }));
      const part = readback(Object.keys(r).reduce((o, k) => {
        if (r.changed.includes(k) || k === 'name') o[k] = r[k];
        return o;
      }, { flags: [], missing: [] }));
      return part.length < full.length ? 'ठीक है, बदल दिया। ' + part : full;
    }
    const p = [];
    p.push(r.name ? r.name : 'नाम नहीं सुना');
    if (r.visitType) p.push(TYPE_HI[r.visitType]);
    if (r.pregnancyMonth) p.push(r.pregnancyMonth + 'वां महीना');
    if (r.childAgeMonths) p.push('बच्चा ' + r.childAgeMonths + ' महीने');
    if (r.weightKg != null) p.push('वजन ' + r.weightKg + ' किलो');
    if (r.bp) p.push('बीपी ' + r.bp.sys + ' बटा ' + r.bp.dia);
    if (r.hb != null) p.push('हीमोग्लोबिन ' + r.hb);
    if (r.ifa) p.push('आयरन की ' + (r.ifaCount ? r.ifaCount + ' ' : '') + 'गोली दी');
    if (r.calcium) p.push('कैल्शियम दिया');
    if (r.vaccines) p.push('टीके: ' + r.vaccines.join(', '));
    if (r.referred) p.push('रेफर किया');
    if (r.nextVisit) p.push('अगली विज़िट ' + hiDate(r.nextVisit));
    let s = p.join('। ') + '।';
    if (r.flags && r.flags.length) s += ' ध्यान दें: ' + r.flags.map(f => f.hi).join(', ') + '।';
    const MISS = { name: 'नाम', weightKg: 'वजन', bp: 'बीपी', hb: 'हीमोग्लोबिन', vaccines: 'टीके का नाम', visitType: 'विज़िट का प्रकार' };
    if (r.missing && r.missing.length) s += ' ' + r.missing.map(m => MISS[m]).join(', ') + ' नहीं मिला।';
    s += ' सही है तो "हाँ" बोलिए।';
    return s;
  }

  const api = { parseVisit, numerify, intent, mergeCorrection, readback, hiDate, TYPE_HI, assess };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BolParser = api;
})(typeof self !== 'undefined' ? self : this);
