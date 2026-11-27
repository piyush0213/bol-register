// Run: node tests/parser.test.js
const assert = require('assert');
const P = require('../web/parser.js');
const today = '2026-11-28T12:00:00';
let pass = 0;
function t(name, fn) { try { fn(); pass++; console.log('ok  ', name); } catch (e) { console.log('FAIL', name, '\n     ', e.message); process.exitCode = 1; } }

t('numerify hundreds, ratio, decimal', () => {
  assert.strictEqual(P.numerify('बीपी एक सौ बीस बटा अस्सी'), 'बीपी 120/80');
  assert.strictEqual(P.numerify('हीमोग्लोबिन नौ पॉइंट पांच'), 'हीमोग्लोबिन 9.5');
  assert.strictEqual(P.numerify('साढ़े दस'), '10.5');
  assert.strictEqual(P.numerify('डेढ़ सौ'), '150');
});

t('full Devanagari ANC report', () => {
  const r = P.parseVisit('सुनीता देवी के घर गई, सात महीने की गर्भवती है, वजन बावन किलो, बीपी एक सौ बीस बटा अस्सी, हीमोग्लोबिन नौ पॉइंट पांच, आयरन की गोली दी, अगली विज़िट पंद्रह दिन बाद', { today });
  assert.strictEqual(r.name, 'सुनीता देवी');
  assert.strictEqual(r.visitType, 'ANC');
  assert.strictEqual(r.pregnancyMonth, 7);
  assert.strictEqual(r.weightKg, 52);
  assert.deepStrictEqual(r.bp, { sys: 120, dia: 80 });
  assert.strictEqual(r.hb, 9.5);
  assert.strictEqual(r.ifa, true);
  assert.strictEqual(r.nextVisit, '2026-12-13');
  assert.strictEqual(r.risk, 'medium');
  assert.deepStrictEqual(r.missing, []);
});

t('real Whisper-small output (spelling noise)', () => {
  const r = P.parseVisit('सूनीता देवी के गर गग, सात महीने की गरभफती है वजन भावन किलो, Bp 120-80, HEMO GLOBIN 9.5, अईरन की गोली दी, अगली विसित पन्द्रह दिन बाद.', { today });
  assert.strictEqual(r.visitType, 'ANC');
  assert.strictEqual(r.weightKg, 52);
  assert.deepStrictEqual(r.bp, { sys: 120, dia: 80 });
  assert.strictEqual(r.hb, 9.5);
  assert.strictEqual(r.ifa, true);
  assert.strictEqual(r.nextVisit, '2026-12-13');
});

t('high risk: high BP + danger sign + severe anaemia', () => {
  const r = P.parseVisit('रीना की विज़िट, नौ महीने की गर्भवती, बीपी 150/100, हीमोग्लोबिन 6.5, पैरों में सूजन और सिर दर्द है, पीएचसी रेफर किया', { today });
  assert.strictEqual(r.name, 'रीना');
  assert.strictEqual(r.risk, 'high');
  assert.ok(r.dangerSigns.includes('Swelling'));
  assert.ok(r.dangerSigns.includes('Severe headache'));
  assert.strictEqual(r.referred, true);
  assert.ok(r.flags.some(f => f.code === 'SEVERE_ANAEMIA'));
});

t('negated symptom is not a danger sign', () => {
  const r = P.parseVisit('कमला गर्भवती है, बुखार नहीं है, बीपी 110/70', { today });
  assert.ok(!r.dangerSigns);
});

t('immunization visit', () => {
  const r = P.parseVisit('पूजा के घर गई, बच्चे को पेंटा और पोलियो का टीका लगा, बच्चा तीन महीने का, वजन साढ़े पांच किलो, अगले महीने खसरा', { today });
  assert.strictEqual(r.name, 'पूजा');
  assert.strictEqual(r.visitType, 'Immunization');
  assert.ok(r.vaccines.includes('Pentavalent') && r.vaccines.includes('OPV'));
  assert.strictEqual(r.weightKg, 5.5);
});

t('PNC visit', () => {
  const r = P.parseVisit('अनीता की डिलीवरी के बाद पहली विज़िट, बीपी 118 बटा 76, बच्चा दूध पी रहा है, 3 तारीख को फिर आऊंगी', { today });
  assert.strictEqual(r.visitType, 'PNC');
  assert.deepStrictEqual(r.bp, { sys: 118, dia: 76 });
  assert.strictEqual(r.nextVisit, '2026-12-03');
});

t('Hinglish romanised', () => {
  const r = P.parseVisit('Meena ke ghar gayi, 6 mahine ki pregnant, weight 48 kg, bp 130/85, hb 10.2, iron ki goli di, next week phir', { today });
  assert.strictEqual(r.name, 'Meena');
  assert.strictEqual(r.visitType, 'ANC');
  assert.strictEqual(r.weightKg, 48);
  assert.strictEqual(r.hb, 10.2);
  assert.strictEqual(r.nextVisit, '2026-12-05');
});

t('intent classification', () => {
  assert.strictEqual(P.intent('हाँ'), 'confirm');
  assert.strictEqual(P.intent('हां सही है'), 'confirm');
  assert.strictEqual(P.intent('जी हां'), 'confirm');
  assert.strictEqual(P.intent('नहीं'), 'reject');
  assert.strictEqual(P.intent('वजन चौवन किलो'), 'correction');
});

t('spoken correction merges only heard fields', () => {
  const r = P.parseVisit('सुनीता देवी के घर गई, गर्भवती, वजन 52 किलो, बीपी 120/80, हीमोग्लोबिन 9.5', { today });
  const c = P.parseVisit('वजन चौवन किलो', { today });
  const m = P.mergeCorrection(r, c);
  assert.strictEqual(m.weightKg, 54);
  assert.strictEqual(m.name, 'सुनीता देवी');
  assert.strictEqual(m.hb, 9.5);
});

t('readback mentions key values', () => {
  const r = P.parseVisit('सुनीता देवी के घर गई, गर्भवती, वजन 52 किलो, बीपी 120/80, हीमोग्लोबिन 9.5', { today });
  const s = P.readback(r);
  assert.ok(s.includes('52 किलो') && s.includes('120 बटा 80') && s.includes('हाँ'));
});

t('ASR slips seen in real runs', () => {
  const r = P.parseVisit('रीना की विज़ित नो महीने की गर्भवती बीपी 150 बतासो, हीमोग्लोबिन 6.5', { today });
  assert.deepStrictEqual(r.bp, { sys: 150, dia: 100 });
  assert.strictEqual(r.pregnancyMonth, 9);
  assert.strictEqual(P.intent('आँ।'), 'confirm');
  assert.strictEqual(P.intent('आप, सही है.'), 'confirm');
  assert.strictEqual(P.intent('हा जी'), 'confirm');
});

t('real Whisper outputs from demo run', () => {
  const a = P.parseVisit('सुनीता देवी के गर गई, सात महीने की गर्भवती है, वजन 52 किलो, बीपी 120 बता 80, हीमोग्लोबिन 9.5, आयरन की 30 गोली दी, अगली विज़िट 15 दिन बाद।', { today });
  assert.strictEqual(a.name, 'सुनीता देवी'); assert.deepStrictEqual(a.bp, { sys: 120, dia: 80 }); assert.strictEqual(a.ifaCount, 30);
  const b = P.parseVisit('रीना की विजट नो महीने की गर्भवती बीपी 150 बतासो, हीमोग्लोबिन 6.5, पैरो में सुजन और सर दर्ध है, पीट्च्ची रेफर किया, कल फिर राएंगी.', { today });
  assert.strictEqual(b.name, 'रीना'); assert.ok(b.dangerSigns.includes('Swelling') && b.dangerSigns.includes('Severe headache'));
  assert.strictEqual(b.referred, true); assert.strictEqual(b.nextVisit, '2026-11-29');
  const c = P.parseVisit('पूजा के गर गई, बच्चा तीन महीने का है, पेंटा और पोलिो का टीका लगा, वजन 6 किलो, अगली विज़िट एक महीने बाद।', { today });
  assert.strictEqual(c.name, 'पूजा'); assert.ok(c.vaccines.includes('OPV')); assert.strictEqual(c.childAgeMonths, 3); assert.strictEqual(c.nextVisit, '2026-12-28');
});

console.log(`\n${pass} passed`);
