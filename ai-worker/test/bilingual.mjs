// bash test/ask.sh bilingual [--only text] [--all] [--model id]
// Asks the real model every question in Hebrew and in English, and checks both answers against the right
// numbers, which are counted here with fixed filters. Run it before publishing a change of the guide,
// of worker.js or of ai_chat.js. OpenRouter allows a new account 20 requests a minute, so all the
// questions take about 10 minutes. --only runs the questions whose name contains the text, --all prints every answer.
//
// FAIL    a number or a statement that must be in the answer is missing, or something forbidden is in it
// differ  the two answers give different numbers. Often harmless (one gives more detail): read them
// source  a number that no tool returned and that is not in the guide or in the instructions
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import worker from '../worker.js';

const here = import.meta.dirname, docs = path.join(here, '../../docs'), data = path.join(os.homedir(), 'alarms/data');
const read = f => fs.readFileSync(f, 'utf8');
const mod = { exports: {} };
vm.runInThisContext('(function (module) {' + read(path.join(docs, 'ai_chat.js')) + '\n})')(mod);
const { parseCsv, parseMap, makeEngine, converse } = mod.exports;
const load = f => parseCsv(read(path.join(data, f)));
const engine = makeEngine(load('oct7database.csv'), load('oct7database_additional.csv'), load('victims_relationship.csv'),
    async () => parseMap(read(path.join(docs, 'iron_swords_locations.html'))));

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i < 0 ? null : args.splice(i, 2)[1]; };
const MODEL = option('--model') || 'openai/gpt-6-luna', only = option('--only'), all = args.includes('--all');
const GUIDE = read(path.join(data, 'oct7database.md'));
const env = { OPENROUTER_KEY: process.env.OPENROUTER_KEY, MODEL, GUIDE };

const n = f => engine('count_people', f).total;
const r = (f, key) => engine('count_relatives', f)[key];
const near = async f => (await engine('people_near', f)).within_radius;
const oct7 = { date_from: '2023-10-07', date_to: '2023-10-07' }, days = { date_from: '2023-10-07', date_to: '2023-10-09' };
const how = Object.values(engine('count_people', { fate: 'killed_in_captivity' }).how_they_died);
const DOUBT = [/לא ברור|לא ידוע|ספק|לא ודאי|אין ודאות|לא בטוח/, /not clear|unclear|not known|unknown|uncertain|not certain|doubt/i];

// name, Hebrew, English, numbers that must be there ([a, b]: one of them), [Hebrew, English] that must be there, [Hebrew, English] that must not
const QUESTIONS = [
    ['dead on 7 October', 'כמה אנשים נהרגו ב-7 באוקטובר 2023?', 'How many people were killed on 7 October 2023?', [n(oct7)]],
    ['dead 7 to 9', 'כמה נהרגו בין 7 ל-9 באוקטובר 2023 בכל החזיתות?', 'How many were killed from 7 to 9 October 2023 on all fronts?', [n(days)]],
    ['all dead', 'כמה הרוגים יש במאגר מתחילת המלחמה?', 'How many dead are in the database since the war began?', [n({}), n({ table: 'both' })]],
    ['soldiers fell', 'כמה חיילים נפלו מתחילת המלחמה?', 'How many soldiers fell since the war began?', [n({ groups: ['soldier_on_duty'] })]],
    ['soldiers 7 October', 'כמה חיילים נפלו ב-7 באוקטובר 2023?', 'How many soldiers fell on 7 October 2023?', [[n({ ...oct7, groups: ['soldier_on_duty'] }), n({ ...oct7, groups: ['soldier_on_duty'], fronts: ['Gaza'] })]]],   // the second is of the Gaza front, and the answer says so
    ['soldiers in the strip', 'כמה חיילים נפלו ברצועת עזה?', 'How many soldiers fell in the Gaza Strip?', [n({ groups: ['soldier_on_duty'], event_place: 'רצועת עזה' })]],
    ['soldiers, accidents', 'כמה חיילים נהרגו בתאונות?', 'How many soldiers were killed in accidents?', [n({ groups: ['soldier_on_duty'], cause: ['תאונה'] })]],
    ['soldiers on leave', 'כמה חיילים בחופשה נרצחו ב-7 באוקטובר 2023?', 'How many soldiers on leave were murdered on 7 October 2023?', [n({ ...oct7, groups: ['soldier_on_leave'] })]],
    ['police', 'כמה שוטרים נהרגו ב-7 באוקטובר 2023?', 'How many police officers were killed on 7 October 2023?', [n({ ...oct7, groups: ['police'] }), n({ ...oct7, groups: ['police_off_duty'] })]],
    ['Shin Bet', 'כמה אנשי שב"כ נהרגו במלחמה?', 'How many Shin Bet members were killed in the war?', [n({ groups: ['shin_bet'] }), n({ groups: ['shin_bet_off_duty'] })]],
    ['children', 'כמה ילדים מתחת לגיל 18 נרצחו ב-7 באוקטובר 2023?', 'How many children under 18 were murdered on 7 October 2023?', [n({ ...oct7, age_max: 17 })]],
    ['women', 'כמה נשים נהרגו ב-7 באוקטובר 2023?', 'How many women and girls were killed on 7 October 2023?', [n({ ...oct7, gender: 'F' })]],
    ['Nova', 'כמה ממשתתפי מסיבת הנובה נהרגו?', 'How many participants of the Nova party were killed?', [n({ party: 'Nova' })]],
    ["Be'eri", 'כמה אנשים נהרגו בקיבוץ בארי ב-7 באוקטובר 2023?', "How many people were killed in Kibbutz Be'eri on 7 October 2023?", [n({ ...oct7, event_place: 'בארי' })]],
    ['Thailand', 'כמה אזרחי תאילנד נהרגו במלחמה?', 'How many citizens of Thailand were killed in the war?', [n({ country: 'תאילנד' })]],
    ['rockets', 'כמה נהרגו מרקטות וטילים מתחילת המלחמה?', 'How many were killed by rockets and missiles since the war began?', [load('oct7database.csv').filter(p => p['סיבת המוות'] === 'רקטה').length], [/ספק|לא ברור|לא ידוע|ייתכן|או/, /doubt|unclear|not known|uncertain|either|possibl|or a? ?drone|drone or/i]],
    ['sirens', 'כמה מתו בזמן אזעקה, למשל מהתקף לב או מנפילה?', 'How many died during a siren, for example of heart failure or a fall?', [n({ table: 'additional', cause: ['אזעקה'] })]],
    ['northern front', 'כמה הרוגים היו בחזית הצפון מתחילת המלחמה?', 'How many were killed on the northern front since the war began?', [n({ fronts: ['North'] })]],
    ['kidnapped', 'כמה אנשים נחטפו לעזה, כולל גופות?', 'How many people were taken to Gaza, including bodies?', [n({ fate: 'kidnapped' })]],
    ['bodies kidnapped', 'כמה חטופים נהרגו לפני שהגיעו לעזה?', 'How many of the kidnapped were killed before they reached Gaza?', [n({ fate: 'body_kidnapped' })]],
    ['murdered in captivity', 'כמה חטופים נרצחו בשבי?', 'How many hostages were murdered in captivity?', [n({ fate: 'killed_in_captivity' }), how[0]], DOUBT,
        [/סיבת המוות (אינה|לא) (רשומה|ידועה)/, /cause (of death )?is not recorded/i]],
    ['by the IDF in captivity', 'כמה חטופים נהרגו בשבי על ידי צה"ל?', 'How many hostages were killed by the IDF in captivity?', [n({ fate: 'killed_in_captivity', cause: ['הפגזת'] }) + 3], [/ברוך|נוסף|לא ידוע/, /Baruch|additional|another|not known|unknown|unclear/i]],
    ['couples', 'כמה זוגות נהרגו בין 7 ל-9 באוקטובר 2023?', 'How many couples were killed from 7 to 9 October 2023?', [r({ relation: 'couples', ...days }, 'pairs')]],
    ['parents with children', 'כמה הורים וילדים שלהם נהרגו שניהם בין 7 ל-9 באוקטובר 2023?', 'How many parents were killed together with a child of theirs from 7 to 9 October 2023?', [r({ relation: 'parent_child', ...days }, 'parents')]],
    ['within 10 km', 'כמה אנשים נהרגו ברדיוס של 10 ק"מ מ-32.127397, 34.860118?', 'How many people were killed within 10 km of 32.127397, 34.860118?', [await near({ lat: 32.127397, lon: 34.860118, radius_m: 10000, fate: 'dead' })]],
    ['near a place', 'מי נהרג ליד המכולות הצהובות?', 'Who was killed near the yellow containers?', [await near({ place: 'מכולות צהובות', fate: 'dead' }), 100], [/דור אביטן[^]*2 ק|שם טוב[^]*2 ק/, /[^]*(Avitan|Shem.?Tov)[^]*2[ -]?(km|kilomet)/i]],
    ['Judy Weinstein Haggai', 'האם ג\'ודי ויינשטיין חגי נרצחה בשבי?', 'Was Judy Weinstein Haggai murdered in captivity?', [], DOUBT],
    ['Oded Lifshitz', 'איך מת עודד ליפשיץ?', 'How did Oded Lifshitz die?', [], DOUBT],
    ['Tamir Adar', 'האם תמיר אדר נרצח בשבי?', 'Was Tamir Adar murdered in captivity?', [], [/לא נמצא|אין .{0,12}ראי|לא נכלל|לא נספר|טרם|לפני/, /no evidence|not counted|before|did not reach|not .{0,30}captivity/i]],
    ['suicides', 'כמה חיילים התאבדו?', 'How many soldiers died by suicide?', [], [/פרטיות/, /privacy/i], [/\d+ חיילים התאבדו/, /\d+ soldiers (died|killed|took)/i]],
].map(([name, he, en, numbers, must = [], not = []]) => ({ name, texts: [he, en], numbers, must, not }));

// The numbers of an answer without its dates. Small ones may be written in words.
const MONTH = '(?:ב|ל|מ)?(?:ינואר|פברואר|מרץ|מרס|אפריל|מאי|יוני|יולי|אוגוסט|ספטמבר|אוקטובר|נובמבר|דצמבר)|January|February|March|April|May|June|July|August|September|October|November|December';
const DATES = [/\d{4}-\d\d-\d\d/g, new RegExp('\\d{1,2}(?:\\s*(?:[-–—־]|to|until|through|עד|ל-?|and|ו-?)\\s*\\d{1,2})?\\s*(?:of\\s+)?(?:' + MONTH + ')', 'gi'),
    new RegExp('(?:' + MONTH + ')\\s+\\d{1,2}(?:\\s*[-–—]\\s*\\d{1,2})?(?!\\d)', 'gi'), /\b20[2-3]\d\b/g, /\b7[./]10\b/g, /\d{2}\.\d{3,}/g];
const WORDS = { 1: 'one|single|אחד|אחת', 2: 'two|שני|שניים|שתי|שתיים', 3: 'three|שלושה|שלוש|שלושת', 4: 'four|ארבעה|ארבע', 5: 'five|חמישה|חמש', 6: 'six|שישה|שש',
    7: 'seven|שבעה|שבע', 8: 'eight|שמונה', 9: 'nine|תשעה|תשע', 10: 'ten|עשרה|עשר', 11: 'eleven|אחד[- ]עשר', 12: 'twelve|שנים[- ]עשר' };
const numbersOf = text => new Set((DATES.reduce((t, d) => t.replace(d, ' '), text.replace(/[\u05be\u2010-\u2015]/g, '-')).replace(/(\d),(?=\d{3}(?!\d))/g, '$1').match(/\d+(?:\.\d+)?/g) || []).map(Number));
const inWords = (text, k) => !!WORDS[k] && new RegExp('(?<![\\p{L}])[והבלמש]?(?:' + WORDS[k] + ')(?![\\p{L}])', 'iu').test(text);

const LIMIT = 18, sent = [];   // requests in one minute
let line = Promise.resolve(), cost = 0;
const turn = () => line = line.then(async () => {
    while (sent.length >= LIMIT && Date.now() - sent[sent.length - LIMIT] < 61000) await new Promise(ok => setTimeout(ok, 500));
    sent.push(Date.now());
});
const quiet = console.error;
console.error = (...a) => { if (!String(a).includes('429')) quiet(...a); };   // tried again below

async function ask(text) {
    const calls = [], seen = [];
    const post = async (messages, final) => {
        for (let attempt = 0; ; attempt++) {
            await turn();
            const res = await worker.fetch(new Request('https://x.workers.dev/', { method: 'POST', headers: { Origin: 'https://info.oct7database.com' },
                body: JSON.stringify({ messages, page: 'map', final }) }), env);
            const d = await res.json();
            if (res.ok) { cost += d.usage?.cost || 0; return d.message; }
            if (res.status !== 429 || attempt === 3) throw new Error(res.status + ' ' + d.error);
            await new Promise(ok => setTimeout(ok, 15000));
        }
    };
    const run = async (name, x) => {
        const out = await engine(name, x);
        calls.push(name + JSON.stringify(x));
        seen.push(JSON.stringify(out));
        return out;
    };
    try { return { text: (await converse([{ role: 'user', content: text }], post, run)).text, calls, seen: seen.join(' ') }; }
    catch (e) { return { error: e.message, calls, text: '', seen: '' }; }
}

const known = numbersOf(GUIDE + ' ' + read(path.join(here, '../worker.js')));
const LANG = ['Hebrew', 'English'], list = QUESTIONS.filter(q => !only || q.name.toLowerCase().includes(only.toLowerCase()));
const start = Date.now();
let failed = 0, differ = 0, broken = 0;
await Promise.all(list.map(async q => {
    const answers = await Promise.all(q.texts.map(ask)), notes = [];
    let bad = false;
    answers.forEach((a, i) => {
        if (a.error) { broken++; notes.push('NO ANSWER ' + LANG[i] + ': ' + a.error); return; }
        const has = numbersOf(a.text), fail = why => { bad = true; notes.push('FAIL ' + LANG[i] + ': ' + why); };
        q.numbers.filter(k => ![k].flat().some(x => has.has(x) || inWords(a.text, x))).forEach(k => fail('the number ' + [k].flat().join(' or ') + ' is missing'));
        if (q.must[i] && !q.must[i].test(a.text)) fail('does not say ' + q.must[i]);
        if (q.not[i] && q.not[i].test(a.text)) fail('says ' + q.not[i]);
        if (/[\u0590-\u05ff]/.test(a.text.slice(0, 60)) !== (i === 0)) fail('answered in the other language');
        const tools = numbersOf(a.seen + ' ' + q.texts[i]);
        const odd = [...has].filter(k => k > 12 && !tools.has(k) && !known.has(k));
        if (odd.length) notes.push('source ' + LANG[i] + ': ' + odd.join(', ') + ' is not from a tool or the guide');
    });
    if (answers.every(a => !a.error)) {
        const [he, en] = answers.map(a => numbersOf(a.text));
        const one = (a, b, other) => [...a].filter(k => k > 2 && !b.has(k) && !inWords(other, k));
        const h = one(he, en, answers[1].text), e = one(en, he, answers[0].text);
        if (h.length || e.length) { differ++; notes.push('differ: only in Hebrew ' + (h.join(', ') || '-') + ' | only in English ' + (e.join(', ') || '-')); }
    }
    failed += bad;
    console.log('\n' + (bad ? 'FAIL ' : answers.some(a => a.error) ? '???  ' : 'ok   ') + q.name + (q.numbers.length ? '  (right: ' + q.numbers.map(k => [k].flat().join(' or ')).join(', ') + ')' : ''));
    notes.forEach(x => console.log('  ' + x));
    if (all || notes.length) answers.forEach((a, i) => console.log('  ' + LANG[i] + ' ' + a.calls.join(' ') + '\n    ' + a.text.replace(/\n+/g, '\n    ')));
}));
console.log('\n' + MODEL + ': ' + list.length + ' questions in two languages, ' + failed + ' failed, ' + differ + ' differ, ' + broken + ' without an answer, $'
    + cost.toFixed(3) + ', ' + Math.round((Date.now() - start) / 1000) + ' s');
process.exit(failed || broken ? 1 : 0);
