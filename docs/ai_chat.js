/* AI button for the map and the table.
 *
 * One file for both pages and both languages: <script src="ai_chat.js" defer></script>
 * The AI chooses filters; the counting is done here, on the public csv files.
 * The OpenRouter key is not here. It is a secret of the Cloudflare Worker, whose
 * code is in ../ai-worker. While ENDPOINT is empty the button is not shown.
 */
(function () {
    'use strict';

    const ENDPOINT = 'https://oct7-ai.yuvharpaz.workers.dev';   // e.g. 'https://oct7-ai.<your-subdomain>.workers.dev'

    const DATA = 'https://raw.githubusercontent.com/yuval-harpaz/alarms/refs/heads/master/data/';
    const SITE = 'https://info.oct7database.com/';
    const MAX_ROUNDS = 6;      // tool rounds for one question
    const MAX_LIST = 40;
    const MAX_GROUPS = 40;

    /* ------------------------------------------------------------- engine */

    function parseCsv(text) {
        const rows = [];
        let row = [], cell = '', quoted = false;
        text = text.replace(/^\ufeff/, '');
        for (let i = 0; i < text.length; i++) {
            const c = text[i];
            if (quoted) {
                if (c !== '"') cell += c;
                else if (text[i + 1] === '"') { cell += '"'; i++; }
                else quoted = false;
            } else if (c === '"') quoted = true;
            else if (c === ',') { row.push(cell); cell = ''; }
            else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
            else if (c !== '\r') cell += c;
        }
        if (cell || row.length) { row.push(cell); rows.push(row); }
        const head = rows.shift();
        return rows.filter(r => r.length > 1)
            .map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] || '').trim()])));
    }

    // Quotes and apostrophes are typed in several ways in Hebrew.
    function norm(s) {
        return String(s || '').toLowerCase().replace(/[\u05f4\u201c\u201d]/g, '"')
            .replace(/[\u05f3\u2018\u2019`]/g, "'").replace(/[\u05be-]/g, ' ')
            .replace(/\s+/g, ' ').trim();
    }

    const FATE = {
        dead: s => /killed|died/.test(s),
        killed_in_captivity: s => s.startsWith('kidnapped; killed'),
        body_kidnapped: s => s.startsWith('killed; kidnapped'),
        kidnapped: s => s.includes('kidnapped'),
        survived_captivity: s => s.includes('kidnapped') && /released|rescued|escaped/.test(s),
        held_hostage_in_place: s => s.includes('hostage'),
        any: () => true,
    };
    const ROLE_GROUP = {
        'חייל': 'soldier_on_duty', 'כיתת כוננות': 'security_squad', 'שוטר': 'police',
        'שב"כ': 'shin_bet', 'צוות רפואי': 'medical', 'רופא': 'medical', 'כבאי': 'firefighter',
    };
    const NOT_A_SOLDIER = '2645';   // Zeev Erlich: an IDF page, but a civilian

    function groupOf(p) {
        if (p.Role !== 'אזרח') return ROLE_GROUP[p.Role] || p.Role;
        return p['הנצחה'].includes('idf.il') && p.pid !== NOT_A_SOLDIER
            ? 'soldier_on_leave' : p['הנצחה'].includes('police.gov.il') ? 'police_off_duty'
                : p['הנצחה'].includes('shabak.gov.il') ? 'shin_bet_off_duty' : 'civilian';
    }

    // A date that is only a year or a month is in range when any day of it is.
    function inRange(date, from, to) {
        const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec(date);
        if (!m) return false;
        const first = m[1] + '-' + (m[2] || '01') + '-' + (m[3] || '01');
        const last = m[1] + '-' + (m[2] || '12') + '-' + (m[3] || '31');
        return (!from || last >= from) && (!to || first <= to);
    }

    const locality = place => place.split(';')[0].trim();
    const fullName = p => [p['שם פרטי'], p['שם נוסף'], p['שם משפחה']].filter(Boolean).join(' ');
    const englishName = p => [p['first name'], p['middle name'], p['last name']].filter(Boolean).join(' ');

    // ויינשטיין, ווינשטיין and וינשטיין are one name.
    const spelling = s => norm(s).replace(/ו+/g, 'ו').replace(/י+/g, 'י');

    function nameMatches(p, wanted) {
        const all = spelling([fullName(p), p['כינוי'], englishName(p), p.nickname].join(' '));
        return spelling(wanted).split(' ').every(w => all.includes(w));
    }

    function matches(p, f) {
        const has = (cols, text) => cols.some(c => norm(p[c]).includes(norm(text)));
        const age = p.Age === '' ? NaN : Number(p.Age);
        if (!(FATE[f.fate || 'dead'] || FATE.dead)(p.Status)) return false;
        if (f.pid && p.pid !== String(f.pid)) return false;
        if ((f.date_from || f.date_to) &&
            !inRange(p[f.date_field === 'death' ? 'Death date' : 'Event date'], f.date_from, f.date_to)) return false;
        if (f.fronts?.length && !f.fronts.includes(p.front)) return false;
        if (f.groups?.length && !f.groups.includes(groupOf(p))) return false;
        if (f.age_min != null && !(age >= f.age_min)) return false;
        if (f.age_max != null && !(Math.floor(age) <= f.age_max)) return false;
        if (f.gender && p.Gender !== f.gender) return false;
        if (typeof f.foreign === 'boolean' && (p.Country !== 'ישראל') !== f.foreign) return false;
        if (f.country && !has(['Country'], f.country)) return false;
        if (f.party && p.Party !== f.party) return false;
        if (f.event_place && !has(['מקום האירוע', 'Event location'], f.event_place)) return false;
        if (f.death_place && !has(['מקום המוות', 'Death location'], f.death_place)) return false;
        if (f.residence && !has(['Residence'], f.residence)) return false;
        if (f.cause?.length && !f.cause.some(c => has(['סיבת המוות'], c))) return false;
        if (f.name && !nameMatches(p, f.name)) return false;
        return true;
    }

    const NONE = '(not recorded)';
    const GROUP_BY = {
        front: p => p.front, group: groupOf, status: p => p.Status,
        cause: p => p['סיבת המוות'], year: p => p['Event date'].slice(0, 4),
        month: p => p['Event date'].slice(0, 7), date: p => p['Event date'],
        age_band: p => p.Age === '' ? '' : p.Age < 18 ? '0-17' : p.Age < 30 ? '18-29'
            : p.Age < 45 ? '30-44' : p.Age < 65 ? '45-64' : '65+',
        gender: p => p.Gender, country: p => p.Country, residence: p => p.Residence,
        event_locality: p => locality(p['מקום האירוע']), party: p => p.Party,
    };
    const IN_ORDER = ['year', 'month', 'date', 'age_band'];

    function describe(p) {
        const d = {
            pid: p.pid, name: fullName(p), english: englishName(p), age: p.Age, residence: p.Residence,
            country: p.Country, group: groupOf(p), status: p.Status, event_date: p['Event date'],
            death_date: p['Death date'], event_place: p['מקום האירוע'], death_place: p['מקום המוות'],
            cause: p['סיבת המוות'], memorial: p['הנצחה'],
        };
        Object.keys(d).forEach(k => { if (!d[k]) delete d[k]; });
        return d;
    }

    function makeEngine(main, additional, relations) {
        const byPid = new Map(main.map(p => [p.pid, p]));
        const clean = v => String(v).replace(/\.0$/, '').trim();
        const rel = new Map(relations.map(r => [clean(r.pid), r]));

        const pool = table => table === 'additional' ? additional
            : table === 'both' ? main.concat(additional) : main;

        function count_people(f) {
            const found = pool(f.table).filter(p => matches(p, f));
            const out = { total: found.length };
            if (f.table === 'both') {
                out.in_main_table = found.filter(p => byPid.has(p.pid)).length;
                out.in_additional_table = found.length - out.in_main_table;
            }
            if (f.cause?.length) {
                const rest = pool(f.table).filter(p => matches(p, { ...f, cause: null }));
                out.note = 'A minimum: of the ' + rest.length + ' people matching the other filters, ' +
                    rest.filter(p => !p['סיבת המוות']).length + ' have no recorded cause of death.';
            }
            const keyOf = GROUP_BY[f.group_by];
            if (keyOf) {
                const n = {};
                found.forEach(p => { const k = keyOf(p) || NONE; n[k] = (n[k] || 0) + 1; });
                const all = Object.entries(n).sort(IN_ORDER.includes(f.group_by)
                    ? (a, b) => a[0] < b[0] ? -1 : 1 : (a, b) => b[1] - a[1]);
                out.breakdown = Object.fromEntries(all.slice(0, MAX_GROUPS));
                if (all.length > MAX_GROUPS) {
                    out.breakdown_cut = (all.length - MAX_GROUPS) + ' more groups not shown';
                }
            }
            if (f.list || f.name || f.pid) {
                out.people = found.slice(0, MAX_LIST).map(describe);
                if (found.length > MAX_LIST) out.people_cut = 'only the first ' + MAX_LIST + ' are listed';
            }
            return out;
        }

        function count_relatives(f) {
            const fate = FATE[f.fate === 'kidnapped' ? 'kidnapped' : 'dead'];
            const ok = pid => {
                const p = byPid.get(pid);
                return !!p && fate(p.Status) &&
                    (!(f.date_from || f.date_to) || inRange(p['Event date'], f.date_from, f.date_to));
            };
            const label = pid => { const p = byPid.get(pid); return fullName(p) + ' (' + p.Age + ')'; };
            const caution = 'Only relatives who were themselves killed or kidnapped are in the data.';

            if (f.relation === 'families') {
                const fam = {};
                rel.forEach((r, pid) => { if (ok(pid)) (fam[r.group] = fam[r.group] || []).push(pid); });
                let all = Object.values(fam).filter(m => m.length > 1);
                if (f.name) all = all.filter(m => m.some(pid => nameMatches(byPid.get(pid), f.name)));
                all.sort((a, b) => b.length - a.length);
                const out = {
                    families_with_2_or_more: all.length,
                    families_with_3_or_more: all.filter(m => m.length > 2).length,
                    people_in_them: all.reduce((s, m) => s + m.length, 0),
                    largest: all.length ? all[0].length : 0, note: caution,
                };
                if (f.list || f.name) out.families = all.slice(0, 15).map(m => m.map(label));
                return out;
            }

            const col = { couples: 'partners', siblings: 'siblings', parent_child: 'parents to',
                          grandparent_grandchild: 'grdparents' }[f.relation];
            if (!col) return { error: 'unknown relation' };
            const twoWay = f.relation === 'couples' || f.relation === 'siblings';
            const pairs = [];
            rel.forEach((r, a) => (r[col] || '').split(';').map(clean).filter(Boolean).forEach(b => {
                if (!ok(a) || !ok(b)) return;
                if (twoWay && Number(a) > Number(b)) return;   // each pair is written on both rows
                if (!twoWay && f.child_age_max != null) {
                    const age = byPid.get(b).Age;
                    if (age === '' || Math.floor(age) > f.child_age_max) return;
                }
                if (f.name && ![a, b].some(x => nameMatches(byPid.get(x), f.name))) return;
                pairs.push([a, b]);
            }));
            const place = pid => locality(byPid.get(pid)['מקום האירוע']);
            const out = { pairs: pairs.length };
            if (twoWay) out.people = new Set(pairs.flat()).size;
            else {
                const [older, younger] = f.relation === 'parent_child'
                    ? ['parents', 'children'] : ['grandparents', 'grandchildren'];
                out[older] = new Set(pairs.map(x => x[0])).size;
                out[younger] = new Set(pairs.map(x => x[1])).size;
            }
            out.families = new Set(pairs.map(x => rel.get(x[0]).group)).size;
            out.pairs_in_the_same_community_on_the_same_date = pairs.filter(([a, b]) =>
                place(a) === place(b) && byPid.get(a)['Event date'] === byPid.get(b)['Event date']).length;
            out.note = caution + (twoWay ? '' : ' Children of any age unless child_age_max was given.');
            if (f.list || f.name) out.list = pairs.slice(0, MAX_LIST).map(([a, b]) => label(a) + ' + ' + label(b));
            return out;
        }

        // Turns filters into the address of the map or the table. What the
        // address cannot say is found by comparing who it would show with who
        // was asked for, and the button then says that the view is wider.
        function show_view(f) {
            const wanted = pool('main').filter(p => matches(p, f));
            if (f.table === 'additional') return { error: 'The additional table is not on the map or in the table page.' };
            if (!wanted.length) return { error: 'No one matches, no button was shown.' };
            const q = new URLSearchParams();
            const onMap = f.page !== 'table';
            const statuses = [...new Set(main.map(p => p.Status))].filter(s => (FATE[f.fate || 'dead'] || FATE.dead)(s));
            const roles = f.groups?.length
                ? [...new Set(main.filter(p => f.groups.includes(groupOf(p))).map(p => p.Role))] : null;
            let shown = main;
            if (wanted.length === 1) {
                q.set('pid', wanted[0].pid);
                shown = wanted;
            } else {
                if (f.fronts?.length) {
                    q.set('front', f.fronts.join(','));
                    shown = shown.filter(p => f.fronts.includes(p.front));
                }
                if (roles) {
                    q.set(onMap ? 'role' : 'Role', roles.join(','));
                    shown = shown.filter(p => roles.includes(p.Role));
                }
                if (onMap) {
                    if ((f.fate || 'dead') !== 'any') {
                        q.set('status', statuses.join(','));
                        shown = shown.filter(p => statuses.includes(p.Status));
                    }
                    if (f.date_from) q.set('from', f.date_from);
                    if (f.date_to) q.set('to', f.date_to);
                    if (f.date_field === 'death') q.set('date', 'dd');
                    shown = shown.filter(p => matches(p, { fate: 'any', date_from: f.date_from,
                        date_to: f.date_to, date_field: f.date_field }));
                    if (f.level) q.set('level', f.level);
                } else {
                    const any = { dead: ['killed', 'died'], kidnapped: ['kidnapped'] }[f.fate || 'dead'];
                    if (any) {
                        q.set('Status', any.join(','));
                        shown = shown.filter(p => any.some(s => p.Status.split('; ').includes(s)));
                    }
                    [['gender', 'Gender'], ['party', 'Party'], ['country', 'Country']].forEach(([k, c]) => {
                        if (!f[k]) return;
                        q.set(c, f[k]);
                        shown = shown.filter(p => p[c] === f[k]);
                    });
                }
            }
            // A few more people than asked for is a view worth opening. The whole
            // map, for a question about one community, is not.
            if (shown.length > wanted.length * 1.1) {
                return { error: 'No button was shown: the page cannot apply all these filters. ' +
                    'If the question is about a place or a name, suggest typing it in the search box of the map.' };
            }
            return {
                result: shown.length === wanted.length
                    ? 'A button was shown to the user. It opens exactly these ' + wanted.length + ' people.'
                    : 'A button was shown to the user. The page cannot apply all the filters: it shows ' +
                      shown.length + ' people, not only the ' + wanted.length + ' asked for. Tell the user.',
                button: { page: onMap ? 'map' : 'table', query: q.toString(), shown: shown.length },
            };
        }

        const tools = { count_people, count_relatives, show_view };
        return function run(name, args) {
            if (!Object.prototype.hasOwnProperty.call(tools, name)) return { error: 'unknown tool' };
            try { return tools[name](args || {}); } catch (e) { return { error: String(e.message || e) }; }
        };
    }

    async function loadEngine() {
        const get = async name => {
            const r = await fetch(DATA + name);
            if (!r.ok) throw new Error(name + ' ' + r.status);
            return parseCsv(await r.text());
        };
        return makeEngine(...await Promise.all(
            ['oct7database.csv', 'oct7database_additional.csv', 'victims_relationship.csv'].map(get)));
    }

    // One question: asks, runs what is asked for, until there is an answer.
    // messages is the conversation, and grows in place.
    async function converse(messages, post, run) {
        const buttons = [];
        for (let round = 0; round < MAX_ROUNDS; round++) {
            const msg = await post(messages, round === MAX_ROUNDS - 1);   // the last one must answer
            messages.push(msg);
            if (!msg.tool_calls?.length) return { text: msg.content, buttons };
            for (const call of msg.tool_calls) {
                let args = {}, result;
                try { args = JSON.parse(call.function.arguments || '{}'); }
                catch { result = { error: 'arguments are not valid JSON' }; }
                result = result || run(call.function.name, args);
                if (result.button) {
                    buttons.push(result.button);
                    result = { result: result.result };
                }
                messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
            }
        }
        throw new Error('rounds');
    }

    if (typeof module !== 'undefined' && module.exports) {   // node, for the tests
        module.exports = { parseCsv, makeEngine, converse };
        return;
    }

    /* --------------------------------------------------------------- page */

    const endpoint = window.OCT7_AI_ENDPOINT || ENDPOINT;
    if (!endpoint) return;
    // The table shows the map in a frame of its own: one button is enough.
    try { if (window.top !== window && window.parent.location.host === location.host) return; }
    catch (e) { /* framed by another site, e.g. oct7database.com: show it */ }

    const he = document.documentElement.lang !== 'en';
    const isMap = typeof window.applyPreset === 'function';
    const T = he ? {
        open: 'שאלו את הנתונים', title: 'שאלות על הנתונים (AI)', ask: 'כתבו שאלה...', send: 'שליחה', close: 'סגירה', fresh: 'שיחה חדשה',
        hello: 'אפשר לשאול על ההרוגים והחטופים במאגר. הספירה נעשית על טבלת המאגר, אבל ה-AI עלול לטעות בהבנת השאלה. כדאי לבדוק מה נספר.',
        privacy: 'השאלות נשלחות לשירות AI חיצוני. אין לכתוב פרטים אישיים.',
        examples: ['כמה חיילים נפלו בשבעה באוקטובר?', 'כמה ילדים נרצחו?', 'כמה זוגות נרצחו יחד?'],
        wait: 'בודק בנתונים...', map: 'הצגה במפה', table: 'הצגה בטבלה',
        busy: 'יש כרגע עומס. נסו שוב בעוד דקה.', long: 'השאלה או השיחה ארוכה מדי. נסו שיחה חדשה.', fail: 'משהו השתבש. נסו שוב.',
    } : {
        open: 'Ask the data', title: 'Questions about the data (AI)', ask: 'Type a question...', send: 'Send', close: 'Close', fresh: 'New chat',
        hello: 'Ask about the people killed and kidnapped in the database. The counting is done on the database table, but the AI may misunderstand a question. Check what was counted.',
        privacy: 'Questions are sent to an external AI service. Do not write personal details.',
        examples: ['How many soldiers fell on October 7?', 'How many children were murdered?', 'How many couples were killed together?'],
        wait: 'Checking the data...', map: 'Show on the map', table: 'Show in the table',
        busy: 'Too many questions right now. Try again in a minute.', long: 'The question or the chat is too long. Start a new chat.', fail: 'Something went wrong. Please try again.',
    };

    const css = `
#ai-open { position: fixed; bottom: 26px; right: 14px; z-index: 1600; padding: 9px 15px; border: 0; border-radius: 20px;
  background: #2f3e4e; color: #fff; font: 14px/1.3 Arial, sans-serif; cursor: pointer; box-shadow: 0 2px 8px rgba(0,0,0,.35); }
#ai-panel { position: fixed; bottom: 26px; right: 14px; z-index: 1601; display: none; flex-direction: column; box-sizing: border-box;
  width: 370px; height: 540px; max-width: calc(100vw - 20px); max-height: calc(100vh - 40px); max-height: calc(100dvh - 40px);
  background: #fff; color: #222; border-radius: 8px; box-shadow: 0 3px 16px rgba(0,0,0,.4); font: 14px/1.5 Arial, sans-serif; }
#ai-panel.open { display: flex; }
#ai-panel * { box-sizing: border-box; }
#ai-panel button { font: inherit; cursor: pointer; }
#ai-head { display: flex; align-items: center; gap: 10px; padding: 9px 12px; background: #2f3e4e; color: #fff; border-radius: 8px 8px 0 0; }
#ai-head b { flex: 1; }
#ai-head button { background: none; border: 0; color: #fff; padding: 0 3px; font-size: 13px; }
#ai-log { flex: 1; overflow-y: auto; padding: 12px; }
#ai-log > div { margin-bottom: 10px; overflow-wrap: anywhere; }
#ai-log .ai-q { background: #e9eef3; border-radius: 8px; padding: 7px 10px; }
#ai-log .ai-note { color: #666; font-size: 12.5px; }
#ai-log p { margin: 0 0 7px; } #ai-log ul { margin: 0 0 7px; padding-inline-start: 20px; }
#ai-log .ai-chip { display: block; margin: 6px 0; padding: 6px 10px; border: 1px solid #b9c4cf; border-radius: 6px; background: #f7f9fb; color: #22496f; text-align: start; }
#ai-form { display: flex; gap: 6px; padding: 9px; border-top: 1px solid #ddd; }
#ai-form textarea { flex: 1; min-width: 0; height: 40px; resize: none; padding: 8px; border: 1px solid #bbb; border-radius: 6px; font: inherit; font-size: 16px; }
#ai-form button { border: 0; border-radius: 6px; padding: 0 14px; background: #2f3e4e; color: #fff; }
#ai-form button:disabled { opacity: .5; }`;

    function el(tag, props, ...kids) {
        const node = Object.assign(document.createElement(tag), props);
        node.append(...kids);
        return node;
    }

    // The answer is written as text nodes, never as html. A link is made only
    // for the sites the answers are supposed to point to.
    const LINKS = /^https:\/\/((www|info)\.)?(oct7database\.com|idf\.il|btl\.gov\.il)(\/|$)|^https:\/\/(laad\.btl|lezichram\.police|www\.izkor|www\.shabak)\.gov\.il\//;
    function inline(node, text) {
        const re = /\*\*(.+?)\*\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?])/g;
        let at = 0, m;
        while ((m = re.exec(text))) {
            node.append(text.slice(at, m.index));
            at = re.lastIndex;
            const url = m[3] || m[4];
            if (m[1]) node.append(el('b', { textContent: m[1] }));
            else if (LINKS.test(url)) node.append(el('a', { href: url, target: '_blank', rel: 'noopener', textContent: m[2] || url }));
            else node.append(m[2] || url);
        }
        node.append(text.slice(at));
        return node;
    }
    function rich(text) {
        const box = el('div', { dir: 'auto' });
        let list = null;
        text.split('\n').forEach(line => {
            const item = /^\s*[-*•]\s+(.*)/.exec(line);
            if (item) {
                if (!list) box.append(list = el('ul', { dir: 'auto' }));
                list.append(inline(el('li', { dir: 'auto' }), item[1]));
            } else {
                list = null;
                if (line.trim()) box.append(inline(el('p', { dir: 'auto' }), line.replace(/^#+\s*/, '')));
            }
        });
        return box;
    }

    let messages = [], engine = null, busy = false, chat = 0;
    const log = el('div', { id: 'ai-log' });
    log.setAttribute('aria-live', 'polite');
    const input = el('textarea', { placeholder: T.ask, maxLength: 1500, dir: 'auto' });
    input.setAttribute('aria-label', T.ask);
    const send = el('button', { type: 'submit', textContent: T.send });
    const form = el('form', { id: 'ai-form' }, input, send);
    const fresh = el('button', { type: 'button', textContent: T.fresh });
    const close = el('button', { type: 'button', textContent: '✕', title: T.close });
    close.setAttribute('aria-label', T.close);
    const panel = el('div', { id: 'ai-panel', dir: he ? 'rtl' : 'ltr' },
        el('div', { id: 'ai-head' }, el('b', { textContent: T.title }), fresh, close), log, form);
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', T.title);
    const opener = el('button', { id: 'ai-open', type: 'button', textContent: T.open });

    function say(node) { log.append(node); log.scrollTop = log.scrollHeight; return node; }

    function welcome() {
        chat++; messages = []; busy = false; send.disabled = false;
        log.replaceChildren();
        say(el('div', {}, T.hello));
        say(el('div', { className: 'ai-note' }, T.privacy));
        const box = el('div');
        T.examples.forEach(q => box.append(el('button', { type: 'button', className: 'ai-chip', textContent: q, onclick: () => ask(q) })));
        say(box);
    }

    function viewButton(b) {
        const text = (b.page === 'map' ? T.map : T.table) + ' (' + b.shown + ')';
        return el('button', { type: 'button', className: 'ai-chip', textContent: text, onclick: () => {
            const pid = new URLSearchParams(b.query).get('pid');
            if (b.page === 'map' && isMap && !pid) {
                window.applyPreset(b.query);
                if (window.innerWidth < 560) panel.classList.remove('open');
            } else {
                const file = b.page === 'map' ? 'iron_swords_locations' : 'table';
                window.open(SITE + file + (he ? '' : '_en') + '.html?' + b.query, '_blank', 'noopener');
            }
        } });
    }

    async function post(all, final) {
        const r = await fetch(endpoint, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ messages: all, page: isMap ? 'map' : 'table', final }),
        });
        const data = await r.json().catch(() => ({}));
        if (!r.ok || !data.message) throw new Error(data.error || 'fail');
        return data.message;
    }

    async function ask(question) {
        question = question.trim();
        if (!question || busy) return;
        busy = true; send.disabled = true; input.value = '';
        const mine = chat, kept = messages.length;
        say(el('div', { className: 'ai-q', dir: 'auto', textContent: question }));
        const wait = say(el('div', { className: 'ai-note', textContent: T.wait }));
        const talk = messages;
        talk.push({ role: 'user', content: question });
        try {
            engine = engine || await loadEngine();
            const answer = await converse(talk, post, engine);
            if (mine !== chat) return;             // a new chat was started meanwhile
            wait.remove();
            const node = rich(answer.text || T.fail);
            const seen = new Set();
            answer.buttons.forEach(b => {
                if (seen.has(b.page + b.query)) return;
                seen.add(b.page + b.query);
                node.append(viewButton(b));
            });
            say(node);
        } catch (e) {
            if (mine !== chat) return;
            console.warn('ai_chat', e);
            talk.length = kept;                    // so the question can be asked again
            wait.textContent = e.message === 'busy' ? T.busy : e.message === 'too_long' ? T.long : T.fail;
            input.value = question;
        }
        busy = false; send.disabled = false;
    }

    form.onsubmit = e => { e.preventDefault(); ask(input.value); };
    input.onkeydown = e => {
        e.stopPropagation();                       // the map has keys of its own
        if (e.key === 'Escape') close.click();
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(input.value); }
    };
    fresh.onclick = () => { welcome(); input.focus(); };
    opener.onclick = () => { panel.classList.add('open'); opener.style.display = 'none'; input.focus(); };
    close.onclick = () => { panel.classList.remove('open'); opener.style.display = ''; opener.focus(); };
    document.head.append(el('style', { textContent: css }));
    // The table page has no viewport tag, so a phone draws it as a wide page and
    // shrinks it. The button and the panel are enlarged by as much.
    const shrunk = window.innerWidth / (window.screen.width || window.innerWidth);
    if (shrunk > 1.3) opener.style.zoom = panel.style.zoom = shrunk * 0.95;
    document.body.append(opener, panel);
    welcome();
})();
