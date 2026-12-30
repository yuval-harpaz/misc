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
    const GUIDE = 'https://github.com/yuval-harpaz/alarms/blob/master/data/oct7database.md';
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

    const bothNames = p => fullName(p) + ' | ' + englishName(p);   // the answer uses the one of its language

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

    // How the hostages who reached Gaza alive died there. The cause of death in the table is blank
    // for most of them. The same list, with its sources, is in alarms/data/oct7database.md.
    const IN_CAPTIVITY = [
        ['murdered by the captors', '560 595 600 608 666 1347 74 100 726 773 1336 1458 19 135 183 417 482 551 552 553 564 584 591 643 1734 1735 2382'],
        ['killed by IDF shelling (for some only probable or suspected)', '122 192 193 207 556 878 1636 1637'],
        ['shot by mistake by the IDF after escaping', '310 1327 1690'],
        ['died of wounds, illness or lack of medical care', '29 648 775'],
        ['shot during a failed rescue attempt, not known by whom', '1452'],
    ].map(([how, pids]) => [how, pids.split(' ')]);
    const howInCaptivity = p => !p.Status.startsWith('kidnapped; killed') ? ''
        : (IN_CAPTIVITY.find(([, pids]) => pids.includes(p.pid)) || ['not known'])[0];

    // The words of a group do not fit each person in it, so asked about one person these are used.
    const ONE_IN_CAPTIVITY = {
        29: 'brought badly wounded to Shifa hospital, and murdered or died of his wounds there on the same day',
        591: 'counted as murdered, but there is a doubt that must be told: he was kidnapped wounded, and it is not clear whether he died of his first wounds, perhaps because of medical neglect, or was deliberately shot again later',
        648: 'died because he did not get medical care', 775: 'badly wounded, treated in a hospital in Gaza and died of his wounds',
        482: 'wounded in a bombing and later murdered in Shifa hospital',
        207: 'probably killed by IDF shelling', 556: 'probably killed by IDF shelling',
        1636: 'died in a tunnel, IDF shelling is suspected', 1637: 'died in a tunnel, IDF shelling is suspected',
        1452: 'shot during a failed rescue attempt, possibly by mistake by the IDF; not known by whom',
        ...Object.fromEntries(['122', '192', '193', '878'].map(pid => [pid, 'killed by IDF shelling'])),
    };

    // "א או ב" and "א \\ ב": the evidence left two possible causes. In doubt when only one of them was asked about.
    const inDoubt = (p, causes) => {
        const options = p['סיבת המוות'].split(/\s+(?:או|\\)\s+/);
        return options.length > 1 && !options.every(o => causes.some(c => norm(o).includes(norm(c))));
    };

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
            cause: p['סיבת המוות'], how_died_in_captivity: howInCaptivity(p) && (ONE_IN_CAPTIVITY[p.pid] || howInCaptivity(p)), memorial: p['הנצחה'],
        };
        Object.keys(d).forEach(k => { if (!d[k]) delete d[k]; });
        return d;
    }

    function makeEngine(main, additional, relations, getMap) {
        const byPid = new Map(main.map(p => [p.pid, p]));
        const clean = v => String(v).replace(/\.0$/, '').trim();
        const rel = new Map(relations.map(r => [clean(r.pid), r]));

        const pool = table => table === 'additional' ? additional
            : table === 'both' ? main.concat(additional) : main;

        function count_people(f) {
            const captivity = f.fate === 'killed_in_captivity';   // how they died is told for each of them, doubts too
            let found = pool(f.table).filter(p => matches(p, f)), doubt = [];
            if (f.cause?.length && !captivity) {
                doubt = found.filter(p => inDoubt(p, f.cause));
                found = found.filter(p => !doubt.includes(p));
            }
            const out = { total: found.length };
            if (doubt.length) {
                const causes = {};
                doubt.forEach(p => { const c = p['סיבת המוות'].replace(/\s+\\\s+/, ' או '); causes[c] = (causes[c] || 0) + 1; });
                out.in_doubt_not_in_total = { people: doubt.length, causes };
                out.doubt_note = 'For these the evidence left two possible causes, and it is not known which. Give the total, then say that there are ' +
                    doubt.length + ' more in doubt, and between what.';
                if (f.list || f.name || f.pid) out.in_doubt_not_in_total.list = doubt.slice(0, MAX_LIST).map(describe);
            }
            if (f.table === 'both') {
                out.in_main_table = found.filter(p => byPid.has(p.pid)).length;
                out.in_additional_table = found.length - out.in_main_table;
            }
            if (captivity && found.length) {
                const how = out.how_they_died = {};
                found.forEach(p => { const k = howInCaptivity(p); how[k] = (how[k] || 0) + 1; });
                out.how_note = 'Always give how_they_died with the total. Not all of them were killed by the captors. Do not say that the cause is not recorded.' +
                    (found.some(p => p.pid === '591') ? ' Oded Lifshitz is counted as murdered by the captors, but it is not clear whether he died of his first wounds. Mention this doubt in a few words.' : '');
            }
            if (f.cause?.length && !captivity) {
                const rest = pool(f.table).filter(p => matches(p, { ...f, cause: null }));
                out.note = 'A minimum: of the ' + rest.length + ' people matching the other filters, ' +
                    rest.filter(p => !p['סיבת המוות']).length + ' have no recorded cause of death.';
            }
            const keyOf = GROUP_BY[f.group_by];
            if (keyOf && !(captivity && f.group_by === 'cause')) {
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
                if (found.length > MAX_LIST) out.people_cut = 'only the first ' + MAX_LIST + ' are listed; make_file gives all of them';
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

        // The AI learns only how many rows the file has. The rows go to the button.
        function make_file(f) {
            if (f.cause?.some(c => /התאבד|אובד|suicid/i.test(c))) {
                return { error: 'Suicides cannot be listed, for privacy reasons.' };
            }
            const people = pool(f.table).filter(p => matches(p, f));
            if (!people.length) return { error: 'No one matches, no button was shown.' };
            const doubt = f.cause?.length ? people.filter(p => inDoubt(p, f.cause)).length : 0;
            return {
                ...(doubt ? { in_doubt: doubt + ' of them have two possible causes of death, written in the file. Say so.' } : {}),
                result: 'A download button was shown to the user: an Excel file with all ' + people.length + ' people, one per row.',
                button: { file: true, filters: f, people, shown: people.length },
            };
        }

        /* Who was near whom, from the public map page and nothing else. Each person there has
           an exact point, or only a neighbourhood (its addresses were not published), or only
           the centre of a general place. Metres are given only between two points. Between the
           centres of places the distance is in km, and rough. */
        let map = null;
        async function places() {
            if (map) return map;
            const m = await getMap();
            const by = list => new Map(list.map(x => [x.name_he, x]));
            return map = { people: new Map(m.people.map(p => [String(p.p), p])), circles: by(m.circles), areas: by(m.polygons) };
        }
        function position(p, m, atDeath) {
            const area = name => ({ kind: 'area', name, ring: m.areas.get(name).ring.map(([lon, lat]) => [lat, lon]) });
            const circle = name => {
                const c = m.circles.get(name);
                return !c || c.general ? null : { kind: 'place', name, at: [c.lat, c.lon] };
            };
            const event = p.red || p.blue ? { kind: p.ap ? 'place' : 'exact', name: p.loc, at: p.red || p.blue }
                : p.poly ? area(p.poly) : p.circ ? circle(p.circ) : null;
            if (!atDeath) return event;
            if (p.white) return { kind: 'exact', name: p.dloc || p.loc, at: p.white };
            if (p.dcirc) return circle(p.dcirc);
            // Died where the event was, unless taken alive or a different place is written.
            return p.dd && !p.s.startsWith('kidnapped') && (!p.dloc || p.dloc === p.loc) ? event : null;
        }
        function metres(a, b) {
            const r = Math.PI / 180, x = (b[1] - a[1]) * r * Math.cos((a[0] + b[0]) / 2 * r), y = (b[0] - a[0]) * r;
            return Math.hypot(x, y) * 6371000;
        }
        const about = d => d < 5 ? 0 : d < 1000 ? Math.max(10, Math.round(d / 10) * 10) : Math.round(d / 100) * 100;
        // Metres from a point to a neighbourhood, 0 inside it.
        function toArea(at, ring) {
            const k = Math.cos(at[0] * Math.PI / 180), xy = ring.map(q => [(q[1] - at[1]) * k * 111195, (q[0] - at[0]) * 111195]);
            let inside = false, best = Infinity;
            for (let i = 1; i < xy.length; i++) {
                const [ax, ay] = xy[i - 1], [bx, by] = xy[i], dx = bx - ax, dy = by - ay;
                if ((ay > 0) !== (by > 0) && ax - ay * dx / dy > 0) inside = !inside;
                const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
                best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
            }
            return inside ? 0 : best;
        }
        const centre = x => x.at || [0, 1].map(i => x.ring.reduce((s, q) => s + q[i], 0) / x.ring.length);
        const km = d => d < 1000 ? 'under 1' : String(Math.round(d / 1000));
        const NEAR = 100;           // metres: what "near" means when no distance is given
        const NEXT_PLACES = 3000;   // metres: how far a general place may be from its centre, and neighbouring towns are sometimes confused
        const MAX_PLACES = 15;      // with more places than this they are joined by town
        const STRIP = 'רצועת עזה';
        const STRIP_NOTE = 'Places in the Gaza Strip come from reports of the army or the families. They are sometimes inaccurate, or treat ' +
            'neighbouring towns as one (for example Jabalia and Beit Lahia), and are corrected from time to time.';
        // How precise a place is, is taken from the map alone. The csv column Event location class is less reliable.
        const PRECISION = {
            exact: 'exact, according to the map', area: 'only the neighbourhood is known here, the exact address is not published',
            place: 'only the general place is known, not where in it',
        };

        // Words of a place are compared without prefixes: המכולות, למכולות and מכולות are the same.
        const BESIDE = /^(סמוך|בסמוך|ליד|בקרבת|מול|near|next|beside|by|close|to|at|the|of|in)$/;
        const words = s => spelling(s).split(/[^\p{L}\p{N}"']+/u).filter(w => w && !BESIDE.test(w));
        const sameWord = (a, b) => {
            const [s, l] = a.length < b.length ? [a, b] : [b, a];
            return s === l || s.length > 2 && l.endsWith(s) && /^[הלבמושכ]{1,2}$/.test(l.slice(0, l.length - s.length));
        };
        // The points of the place with this name. Places written as "near" it are only used if there is no other.
        function placeAnchor(text, m, atDeath) {
            const wanted = words(text), found = [];
            if (!wanted.length) return { error: 'No place was given.' };
            m.people.forEach(p => {
                const name = atDeath ? p.dloc || p.loc : p.loc, english = atDeath ? p.dloce || p.loce : p.loce;
                if (![name, english].some(n => { const has = words(n || ''); return wanted.every(w => has.some(h => sameWord(w, h))); })) return;
                const it = position(p, m, atDeath);
                found.push({ name, at: it?.kind === 'exact' ? it.at : null, beside: spelling(name).split(/[\s;]+/).some(w => /^(ב?סמוך|ליד|בקרבת|מול)$/.test(w)) });
            });
            const names = [...new Set(found.map(x => x.name))];
            if (!found.length) return { error: 'No place on the map has this name. Try fewer words or another spelling, or count_people with event_place.' };
            const points = found.filter(x => x.at), itself = points.filter(x => !x.beside), use = itself.length ? itself : points;
            if (!use.length) return { error: 'Only the general area of this place is known, so no distance can be measured. Use count_people with event_place.', places: names.slice(0, 15) };
            const at = [...new Map(use.map(x => [x.at.join(), x.at])).values()];
            if (at.some(a => metres(at[0], a) > 400)) {
                return { error: 'This name covers a whole community or several places. For everyone in it use count_people with event_place. For distances call again with one of these places.', places: names.slice(0, 25) };
            }
            return { at, names: [...new Set(use.map(x => x.name))] };
        }

        const NOVA = 'פסטיבל נובה';
        const NOVA_NOTE = 'People whose place is only the Nova festival, with no exact point: it is likely that they died in the ' +
            'vicinity, but some bodies may have been brought there from kilometres away. They are not among the people counted within the radius. Always tell the user both parts of this.';

        async function people_near(f) {
            const find = (pid, name) => pid ? main.filter(p => p.pid === String(pid)) : name ? main.filter(p => nameMatches(p, name)) : [];
            const pick = (pid, name) => {
                const found = find(pid, name);
                if (found.length === 1) return found[0];
                return { error: found.length ? 'Several people match. Call again with the pid of the right one, or ask the user which.'
                    : 'No one with this name or pid is in the main table. People of the additional table are not on the map.',
                    people: found.slice(0, 10).map(p => ({ pid: p.pid, name: fullName(p), age: p.Age, event_date: p['Event date'], event_place: p['מקום האירוע'] })) };
            };
            // Around a person, a point the user gave, or a place by its name.
            const spotGiven = f.lat != null || f.lon != null ? [Number(f.lat), Number(f.lon)] : null;
            if (spotGiven && !(spotGiven[0] > 20 && spotGiven[0] < 40 && spotGiven[1] > 25 && spotGiven[1] < 60)) {
                return { error: 'Not a point on this map. Latitude comes first, for example 31.42, 34.49.' };
            }
            const m = await places(), atDeath = f.at === 'death';
            const anchor = spotGiven || !f.place ? null : placeAnchor(f.place, m, atDeath);
            if (anchor?.error) return anchor;
            const who = spotGiven || anchor ? null : pick(f.pid, f.name);
            if (who?.error) return who;
            const day = p => p[atDeath ? 'Death date' : 'Event date'];
            const spot = p => m.people.has(p.pid) ? position(m.people.get(p.pid), m, atDeath) : null;
            const place = p => p[atDeath ? 'מקום המוות' : 'מקום האירוע'];
            const family = p => who && rel.has(p.pid) && rel.has(who.pid) && rel.get(p.pid).group === rel.get(who.pid).group;
            const short = p => ({ pid: p.pid, name: bothNames(p), age: p.Age, group: groupOf(p), status: p.Status, place: place(p),
                                  ...(who && day(p) === day(who) ? {} : { date: day(p) }), ...(p !== who && family(p) ? { same_family: true } : {}) });
            const me = who ? spot(who) : { kind: 'exact', at: spotGiven || [0, 1].map(i => anchor.at.reduce((s, a) => s + a[i], 0) / anchor.at.length) };
            const from = anchor ? anchor.at : [me?.at];
            const out = { ...(who ? { person: short(who), date: day(who) } : anchor ? { around: anchor.names } : { point: spotGiven.join(', ') }), compared: atDeath ? 'places of death' : 'places of the event (where killed, wounded or kidnapped)' };
            if (!me) return { ...out, error: 'The map has no usable location for this person' + (atDeath ? ' at death.' : '.') };
            if (who) out.precision = PRECISION[me.kind];
            // Only a point that the public map itself shows. A neighbourhood or a general place has none.
            const coordinates = x => {
                const shown = x && x.at && (x.kind === 'exact' || x.name !== NOVA && !m.circles.has(x.name)) ? x.at : null;
                return shown ? { coordinates: shown.join(', ') } : {};
            };
            if (who) Object.assign(out, coordinates(me));
            else if (anchor) out.coordinates = anchor.at.slice(0, 5).map(a => a.join(', '));
            if (who && place(who).startsWith(STRIP)) out.strip_note = STRIP_NOTE;
            if (me.kind === 'place' && me.name === NOVA) out.nova_note = NOVA_NOTE;

            if (who && (f.other_pid || f.other_name)) {
                const other = pick(f.other_pid, f.other_name);
                if (other.error) return { ...out, ...other };
                const it = spot(other);
                if (it?.kind === 'place' && it.name === NOVA) out.nova_note = NOVA_NOTE;
                out.other = { ...short(other), ...coordinates(it), date: day(other), precision: it ? PRECISION[it.kind] : 'no usable location' };
                if (place(other).startsWith(STRIP)) out.strip_note = STRIP_NOTE;
                if (it && me.kind === 'exact' && it.kind === 'exact') out.metres_apart = about(metres(me.at, it.at));
                else if (!it) out.distance = 'not known';
                else if (it.name === me.name) out.distance = 'not known, but both are in: ' + me.name;
                else out.rough_km_between_the_centres_of_the_places = km(metres(centre(me), centre(it)));
                return out;
            }

            const given = Number(f.radius_m) > 0, radius = given ? Math.max(10, Number(f.radius_m)) : NEAR;
            // A general place is mentioned when its uncertainty overlaps the radius.
            const reach = NEXT_PLACES + (me.kind === 'exact' || radius > NEAR ? radius : 0);
            const near = [], inside = [], unsure = [], beyond = [], next = {};
            const nextTo = (p, it) => {
                const d = metres(centre(me), centre(it));
                if (d > reach) return;
                const at = it.kind === 'exact' ? place(p).split(';').slice(0, 2).join(';') : it.name;
                const n = next[at] = next[at] || { place: at, d, people: 0, names: [] };
                n.d = Math.min(n.d, d);
                n.people++;
                if (n.names.length < 5) n.names.push(bothNames(p));
            };
            main.forEach(p => {
                if (p === who || !(FATE[f.fate || 'any'] || FATE.any)(p.Status)) return;
                if (who ? !f.any_date && day(p) !== day(who)
                    : (f.date_from || f.date_to) && !inRange(day(p), f.date_from, f.date_to)) return;
                const it = spot(p);
                if (!it) return;
                if (me.kind === 'exact' && it.kind === 'exact') {
                    const d = Math.min(...from.map(a => metres(a, it.at)));
                    (d <= radius ? near : beyond).push([d, p]);
                } else if (me.kind === 'area' || it.kind === 'area') {
                    const [a, b] = me.kind === 'area' ? [me, it] : [it, me];
                    if (me.kind === 'exact') {
                        // The whole neighbourhood is within the radius, or only a part of it.
                        if (from.some(at => a.ring.every(q => metres(at, q) <= radius))) inside.push(p);
                        else if (from.some(at => toArea(at, a.ring) <= radius)) unsure.push(p);
                    } else if (b.kind === 'area' ? a.name === b.name : b.kind === 'exact' && toArea(b.at, a.ring) <= Math.min(radius, NEAR)) unsure.push(p);
                    else if (radius > NEAR) nextTo(p, it);
                } else if (!who) nextTo(p, it);
                else if (it.name === me.name || it.name.startsWith(me.name + ';') || me.name.startsWith(it.name + ';')) unsure.push(p);
                else nextTo(p, it);
            });
            near.sort((a, b) => a[0] - b[0]);
            if (me.kind === 'exact') {
                out.radius_m = radius;
                // The model sometimes writes the usual 100 metres itself, so this is said then too.
                if (radius === NEAR) out.usual_radius = 'These are the usual ' + NEAR + ' metres. Unless the user named this distance or asked only for coordinates: ' +
                    'if they asked who, write the names, and let the one closing question be whether they want 2 km or another distance (not whether they want more names).';
                out.within_radius = near.length + inside.length;
                if (inside.length) out.of_them_known_only_to_a_neighbourhood = inside.length;
                out.at_the_same_point = near.filter(x => x[0] < 5).length;
                const by = {};
                // Inside a neighbourhood only the distance to its nearest edge can be told.
                const all = near.concat(inside.map(p => [Math.min(...from.map(a => toArea(a, spot(p).ring))), p])).sort((a, b) => a[0] - b[0]);
                const towns = new Set(all.map(([, p]) => place(p))).size > MAX_PLACES, most = towns ? 5 : 20;
                all.forEach(([d, p]) => {
                    const parts = place(p).split(';').map(x => x.trim());   // the strip and Lebanon are not towns
                    const at = towns ? parts.slice(0, /^(רצועת עזה|דרום לבנון)$/.test(parts[0]) ? 2 : 1).join('; ') : place(p);
                    const n = by[at] = by[at] || { place: at, people: 0, metres_from: about(d), names: [],
                        ...(at === NOVA && !towns ? { note: 'these have a point on the map, only without a more specific name' } : {}) };
                    n.people++; if (n.names.length < most) n.names.push(bothNames(p));
                });
                const groups = {};
                all.forEach(([, p]) => { const g = groupOf(p); groups[g] = (groups[g] || 0) + 1; });
                out.by_group = groups;
                const list = Object.values(by);
                if (towns) {
                    out.joined_by_town = 'by_place is by town, most people first; metres_from is to the nearest of them; names are only the first few';
                    list.sort((a, b) => b.people - a.people);
                }
                out.by_place = list.slice(0, 2 * MAX_PLACES);
                if (list.length > 2 * MAX_PLACES) out.by_place_left_out = { places: list.length - 2 * MAX_PLACES, people: list.slice(2 * MAX_PLACES).reduce((s, x) => s + x.people, 0) };
                out.people = near.slice(0, MAX_LIST).map(([d, p]) => ({ metres: about(d), ...short(p) }));
                if (!all.length) {
                    out.nearest_outside_the_radius = beyond.sort((a, b) => a[0] - b[0]).slice(0, 8).map(([d, p]) => ({ metres: about(d), ...short(p) }));
                }
                if (near.length > MAX_LIST) out.people_cut = 'only the nearest ' + MAX_LIST + ' are listed';
            }
            out.same_area_total = unsure.length;   // distance unknown
            if (unsure.length) out.same_area_people = unsure.slice(0, 20).map(short);
            if (unsure.some(p => spot(p).name === NOVA)) out.nova_note = NOVA_NOTE;
            if (unsure.length > 20) out.same_area_cut = 'There are ' + unsure.length + ' people. Only 20 of them are listed here, in no particular order.';
            const places3 = Object.values(next).sort((a, b) => a.d - b.d);
            if (places3.length) {
                const sum = list => list.reduce((s, x) => s + x.people, 0);
                out.other_places_people_total = sum(places3);
                if (me.kind !== 'exact') out.other_places_up_to_rough_km = km(reach);
                // Even with the uncertainty the place is within the radius.
                const whole = d => me.kind === 'exact' && d + NEXT_PLACES <= radius;
                if (places3.some(x => whole(x.d))) out.other_places_people_surely_within_radius = sum(places3.filter(x => whole(x.d)));
                const shown = places3.length > 8 ? [...places3].sort((a, b) => b.people - a.people).slice(0, 12) : places3;
                out.other_places = shown.map(({ d, ...x }) => ({ ...x, rough_km: km(d) }));
                if (places3.length > shown.length) out.other_places_cut = 'only the ' + shown.length + ' places with the most people, of ' + places3.length;
                if (places3.some(x => x.place.startsWith(STRIP))) out.strip_note = STRIP_NOTE;
                if (places3.some(x => x.place === NOVA)) out.nova_note = NOVA_NOTE;
            }
            out.names_note = 'Every name is written in Hebrew | English. Write only the one of the language of your answer.';
            out.note = 'Near on the map ' + (f.any_date || !who ? '' : 'and on the same date ') + 'does not mean together: the hour is not known.';
            const at = centre(me);
            // From 17 the map shows every name. A wider radius is fitted into about 600 pixels.
            const fit = Math.floor(Math.log2(156543 * Math.cos(at[0] * Math.PI / 180) * 300 / radius));
            const q = new URLSearchParams({ level: 'marks', center: at.map(x => x.toFixed(5)).join(','), zoom: String(Math.max(7, Math.min(17, fit))) });
            if (!who) {
                if (f.date_from) q.set('from', f.date_from);
                if (f.date_to) q.set('to', f.date_to);
                if (atDeath) q.set('date', 'dd');
            } else if (/^\d{4}-\d\d-\d\d$/.test(day(who)) && !f.any_date) {
                q.set('from', day(who));
                q.set('to', day(who));
                if (atDeath) q.set('date', 'dd');
            }
            out.result = 'A button was shown to the user. It opens the map at this place.';
            out.button = { page: 'map', query: q.toString(), place: true };
            return out;
        }

        const tools = { count_people, count_relatives, show_view, make_file, people_near };
        return function run(name, args) {
            if (!Object.prototype.hasOwnProperty.call(tools, name)) return { error: 'unknown tool' };
            const failed = e => ({ error: String(e.message || e) });
            try {
                const out = tools[name](args || {});
                return out instanceof Promise ? out.catch(failed) : out;
            } catch (e) { return failed(e); }
        };
    }

    // The lists of people and places that are written inside the public map page.
    function parseMap(html) {
        const list = name => JSON.parse(new RegExp('const ' + name + ' = (\\[.*\\]);').exec(html)[1]);
        return { people: list('PEOPLE'), circles: list('CIRCLES'), polygons: list('POLYGONS') };
    }

    async function loadEngine() {
        const getMap = async () => {   // about 1 MB, only when a question needs it
            const r = await fetch(SITE + 'iron_swords_locations.html');
            if (!r.ok) throw new Error('map ' + r.status);
            return parseMap(await r.text());
        };
        const get = async name => {
            const r = await fetch(DATA + name);
            if (!r.ok) throw new Error(name + ' ' + r.status);
            return parseCsv(await r.text());
        };
        return makeEngine(...await Promise.all(
            ['oct7database.csv', 'oct7database_additional.csv', 'victims_relationship.csv'].map(get)), getMap);
    }

    // One question: asks, runs what is asked for, until there is an answer.
    // messages is the conversation, and grows in place.
    // The usual 100 metres are only a guess of what "near" means. The model often forgets to ask, so it is added here.
    function askDistance(question, answer) {
        const named = /\d\s*(?:m\b|km\b|met|kilomet|מטר|מ['׳]|ק["״]?מ|קילומטר)/i.test(question);
        const offered = /(?:^|\D)2[\s-]*(?:km|kilomet|ק["״]?מ|קילומטר)/i.test(answer.slice(-250));
        const point = /\d{2}\.\d{3,}/, onlyPoint = point.test(answer) && !point.test(question);   // asked for coordinates
        if (named || offered || onlyPoint) return '';
        return /[\u0590-\u05ff]/.test(question) ? '\n\nהחיפוש היה בטווח של 100 מטר. לבדוק גם בטווח של 2 ק"מ, או במרחק אחר?'
            : '\n\nThe search was within 100 metres. Should I also check within 2 km, or another distance?';
    }

    async function converse(messages, post, run) {
        const buttons = [], question = messages[messages.length - 1].content;
        let usual = false;
        for (let round = 0; round < MAX_ROUNDS; round++) {
            const msg = await post(messages, round === MAX_ROUNDS - 1);   // the last one must answer
            if (usual && !msg.tool_calls?.length && msg.content) msg.content += askDistance(question, msg.content);
            messages.push(msg);
            if (!msg.tool_calls?.length) return { text: msg.content, buttons };
            for (const call of msg.tool_calls) {
                let args = {}, result;
                try { args = JSON.parse(call.function.arguments || '{}'); }
                catch { result = { error: 'arguments are not valid JSON' }; }
                result = result || await run(call.function.name, args);
                if (result.usual_radius) usual = true;
                if (result.button) {
                    const { button, ...rest } = result;
                    buttons.push(button);
                    result = rest;
                }
                messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
            }
        }
        throw new Error('rounds');
    }

    /* --------------------------------------------------------------- xlsx */

    // An xlsx is a zip of a few xml files, so no library is needed. Every cell is
    // a number or plain text, never a formula. Dates stay text: some are partial.
    function crc32(bytes) {
        let c = ~0;
        for (const b of bytes) { c ^= b; for (let k = 0; k < 8; k++) c = c >>> 1 ^ (c & 1 ? 0xEDB88320 : 0); }
        return ~c >>> 0;
    }
    async function zip(files) {
        const enc = new TextEncoder(), parts = [], index = [];
        let at = 0;
        const le = (...pairs) => {
            const out = [];
            pairs.forEach(([v, size]) => { for (let i = 0; i < size; i++) out.push(v / 2 ** (8 * i) & 255); });
            return new Uint8Array(out);
        };
        for (const [path, text] of files) {
            const name = enc.encode(path), raw = enc.encode(text);
            let data = raw, method = 0;
            if (typeof CompressionStream === 'function') {
                try {
                    const packed = new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'));
                    data = new Uint8Array(await new Response(packed).arrayBuffer());
                    method = 8;
                } catch (e) { /* an old browser: stored without compression */ }
            }
            // utf-8 names, method, time, date (1 Jan 1980), crc, sizes, name length, extra length
            const common = [[0x0800, 2], [method, 2], [0, 2], [33, 2], [crc32(raw), 4], [data.length, 4], [raw.length, 4], [name.length, 2], [0, 2]];
            const local = le([0x04034b50, 4], [20, 2], ...common);
            parts.push(local, name, data);
            index.push(le([0x02014b50, 4], [20, 2], [20, 2], ...common, [0, 2], [0, 2], [0, 2], [0, 4], [at, 4]), name);
            at += local.length + name.length + data.length;
        }
        const size = index.reduce((s, x) => s + x.length, 0);
        return new Blob([...parts, ...index, le([0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2], [size, 4], [at, 4], [0, 2])],
            { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    }

    // sheets: [{ name, rows, widths, table }]. table: the first row is a header with filters.
    function makeXlsx(sheets, rtl) {
        const esc = s => String(s).replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        const col = i => (i > 25 ? col(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + i % 26);
        const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
        const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
        const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
        const pack = 'http://schemas.openxmlformats.org/package/2006/';
        const kind = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
        const sheet = s => {
            const rows = s.rows.map((r, y) => '<row r="' + (y + 1) + '">' + r.map((v, x) => {
                if (v === '' || v == null) return '';
                const at = '<c r="' + col(x) + (y + 1) + '"' + (s.table && !y ? ' s="1"' : s.table ? '' : x ? ' s="2"' : ' s="1"');
                return typeof v === 'number' ? at + '><v>' + v + '</v></c>'
                    : at + ' t="inlineStr"><is><t xml:space="preserve">' + esc(v) + '</t></is></c>';
            }).join('') + '</row>').join('');
            return head + '<worksheet xmlns="' + main + '"><sheetViews><sheetView workbookViewId="0"' + (rtl ? ' rightToLeft="1"' : '') + '>' +
                (s.table ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : '') + '</sheetView></sheetViews><cols>' +
                s.widths.map((w, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>').join('') +
                '</cols><sheetData>' + rows + '</sheetData>' +
                (s.table ? '<autoFilter ref="A1:' + col(s.rows[0].length - 1) + s.rows.length + '"/>' : '') + '</worksheet>';
        };
        return zip([
            ['[Content_Types].xml', head + '<Types xmlns="' + pack + 'content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
                '<Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="' + kind + 'sheet.main+xml"/>' +
                '<Override PartName="/xl/styles.xml" ContentType="' + kind + 'styles+xml"/>' +
                sheets.map((s, i) => '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="' + kind + 'worksheet+xml"/>').join('') + '</Types>'],
            ['_rels/.rels', head + '<Relationships xmlns="' + pack + 'relationships"><Relationship Id="rId1" Type="' + rel + '/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
            ['xl/workbook.xml', head + '<workbook xmlns="' + main + '" xmlns:r="' + rel + '"><sheets>' +
                sheets.map((s, i) => '<sheet name="' + esc(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join('') + '</sheets></workbook>'],
            ['xl/_rels/workbook.xml.rels', head + '<Relationships xmlns="' + pack + 'relationships">' +
                sheets.map((s, i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + rel + '/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>').join('') +
                '<Relationship Id="rId' + (sheets.length + 1) + '" Type="' + rel + '/styles" Target="styles.xml"/></Relationships>'],
            // cell styles: 0 plain, 1 bold, 2 wrapped
            ['xl/styles.xml', head + '<styleSheet xmlns="' + main + '"><fonts count="2"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font></fonts>' +
                '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders>' +
                '<cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf xfId="0"/><xf xfId="0" fontId="1" applyFont="1" applyAlignment="1"><alignment vertical="top"/></xf>' +
                '<xf xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'],
            ...sheets.map((s, i) => ['xl/worksheets/sheet' + (i + 1) + '.xml', sheet(s)]),
        ]);
    }

    const GROUP_NAMES = {   // Hebrew, English
        soldier_on_duty: ['חייל, נפל בתפקיד', 'Soldier, fell on duty'],
        soldier_on_leave: ['חייל, לא בתפקיד', 'Soldier, not on duty'],
        civilian: ['אזרח', 'Civilian'], security_squad: ['כיתת כוננות', 'Local security squad'],
        police: ['שוטר, נפל בתפקיד', 'Police, fell on duty'], police_off_duty: ['שוטר, לא בתפקיד', 'Police, not on duty'],
        shin_bet: ['שב"כ, נפל בתפקיד', 'Shin Bet, fell on duty'], shin_bet_off_duty: ['שב"כ, לא בתפקיד', 'Shin Bet, not on duty'],
        medical: ['צוות רפואי', 'Medical'], firefighter: ['כבאי', 'Firefighter'],
    };
    // Kidnapped people who came back are in the table too, so "fell" is only for the dead.
    const groupName = (p, he) => {
        const g = groupOf(p), name = GROUP_NAMES[g] ? GROUP_NAMES[g][he ? 0 : 1] : g;
        return FATE.dead(p.Status) ? name : name.replace(/, (נפל בתפקיד|fell on duty)$/, he ? ', בתפקיד' : ', on duty');
    };
    const FILTER_NAMES = {
        table: ['טבלה', 'Table'], fate: ['גורל', 'Fate'], date_from: ['מתאריך', 'From date'], date_to: ['עד תאריך', 'To date'],
        date_field: ['לפי תאריך', 'By date of'], fronts: ['חזית', 'Front'], groups: ['קבוצה', 'Group'], age_min: ['גיל מ-', 'Age from'],
        age_max: ['גיל עד (כולל)', 'Age to (inclusive)'], gender: ['מגדר', 'Gender'], foreign: ['אזרחות זרה', 'Foreign'], country: ['מדינה', 'Country'],
        party: ['מסיבה', 'Party'], event_place: ['מקום האירוע', 'Event place'], death_place: ['מקום המוות', 'Death place'],
        residence: ['מקום מגורים', 'Residence'], cause: ['סיבת המוות', 'Cause of death'], name: ['שם', 'Name'], pid: ['pid', 'pid'],
    };
    const VALUE_NAMES = {
        main: ['ראשית', 'main'], additional: ['נוספת (מוות עקיף ועוד)', 'additional (indirect deaths and more)'], both: ['שתי הטבלאות', 'both'],
        dead: ['הרוגים', 'dead'], killed_in_captivity: ['נהרגו בשבי', 'killed in captivity'], body_kidnapped: ['גופה שנחטפה', 'body kidnapped'],
        kidnapped: ['חטופים', 'kidnapped'], survived_captivity: ['שרדו את השבי', 'survived captivity'],
        held_hostage_in_place: ['הוחזקו כבני ערובה במקום', 'held hostage in place'], any: ['הכול', 'any'],
        event: ['האירוע', 'event'], death: ['המוות', 'death'], true: ['כן', 'yes'], false: ['לא', 'no'],
    };

    function peopleFile(people, filters, question, he) {
        const L = he ? 0 : 1;
        const keys = [...new Set(people.flatMap(p => Object.keys(p)))];
        const wide = { 'הנצחה': 40, link: 40, 'מקום האירוע': 30, 'מקום המוות': 30, 'Event location': 30, 'Death location': 30, Status: 22 };
        const number = (k, v) => (k === 'pid' || k === 'Age') && /^\d+(\.\d+)?$/.test(v) ? Number(v) : v;
        const rows = [['pid', ['סיווג', 'Group'][L], ...keys.slice(1)],
            ...people.map(p => [number('pid', p.pid), groupName(p, he), ...keys.slice(1).map(k => number(k, p[k] || ''))])];
        const value = v => Array.isArray(v) ? v.map(value).join('; ') : (GROUP_NAMES[v] || VALUE_NAMES[v] || [v, v])[L];
        const shown = { table: 'main', fate: 'dead', ...filters };
        const day = new Date(), date = [day.getFullYear(), day.getMonth() + 1, day.getDate()].map(x => String(x).padStart(2, '0')).join('-');
        const about = [
            [['השאלה', 'Question'][L], question],
            [['שורות בקובץ', 'Rows in the file'][L], people.length],
            ...Object.keys(FILTER_NAMES).filter(k => shown[k] != null && shown[k] !== '' && !(Array.isArray(shown[k]) && !shown[k].length))
                .map(k => [FILTER_NAMES[k][L], value(shown[k])]),
            [['תאריך ההורדה', 'Downloaded on'][L], date],
            [['מקור', 'Source'][L], 'https://www.oct7database.com'],
            [['לתשומת לב', 'Please note'][L], ['ה-AI בחר את המסננים לפי השאלה ועלול לטעות. כדאי לבדוק שהם מה שהתכוונתם אליו. השורות עצמן הועתקו מהמאגר ללא AI.',
                'The AI chose the filters from the question and may be wrong. Check that they are what you meant. The rows themselves were copied from the database without AI.'][L]],
            ['', ['המאגר נבנה בידי מתנדבים ואינו מקור רשמי. חלק מהמקרים חסרים.', 'The database is built by volunteers and is not an official source. Some cases are missing.'][L]],
            ['', ['חלק מהתאריכים חלקיים (רק שנה או שנה וחודש), ולכן התאריכים שמורים כטקסט.', 'Some dates are partial (only a year, or a year and a month), so dates are kept as text.'][L]],
            [['תיקונים', 'Corrections'][L], 'info@oct7database.com'],
        ];
        return {
            name: 'oct7database_' + date + '_' + people.length + '.xlsx',
            blob: makeXlsx([
                { name: ['נתונים', 'Data'][L], rows, table: true, widths: [7, 20, ...keys.slice(1).map(k => wide[k] || 14)] },
                { name: ['על הקובץ', 'About'][L], rows: about, widths: [22, 90] },
            ], he),
        };
    }

    if (typeof module !== 'undefined' && module.exports) {   // node, for the tests
        module.exports = { parseCsv, parseMap, makeEngine, converse, peopleFile };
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
        open: 'שאלו את הנתונים', title: 'שאלות על הנתונים (AI)', ask: 'כתבו שאלה...', send: 'שליחה', close: 'סגירה', about: 'מידע', model: 'מודל ה-AI: ', guide: 'המדריך לנתונים שה-AI קורא לפני כל תשובה', fresh: 'שיחה חדשה',
        hello: 'אפשר לשאול על ההרוגים והחטופים במאגר. הספירה נעשית על טבלת המאגר, אבל ה-AI עלול לטעות בהבנת השאלה. כדאי לבדוק מה נספר.',
        privacy: 'השאלות נשלחות לשירות AI חיצוני. אין לכתוב פרטים אישיים.',
        examples: ['כמה חיילים נפלו בשבעה באוקטובר?', 'כמה ילדים נרצחו?', 'כמה זוגות נרצחו יחד?'],
        wait: 'בודק בנתונים...', file: 'הורדת קובץ Excel', rows: 'שורות', map: 'הצגה במפה', table: 'הצגה בטבלה',
        busy: 'יש כרגע עומס. נסו שוב בעוד דקה.', long: 'השאלה או השיחה ארוכה מדי. נסו שיחה חדשה.', fail: 'משהו השתבש. נסו שוב.',
    } : {
        open: 'Ask the data', title: 'Questions about the data (AI)', ask: 'Type a question...', send: 'Send', close: 'Close', about: 'About', model: 'AI model: ', guide: 'The guide to the data, which the AI reads before every answer', fresh: 'New chat',
        hello: 'Ask about the people killed and kidnapped in the database. The counting is done on the database table, but the AI may misunderstand a question. Check what was counted.',
        privacy: 'Questions are sent to an external AI service. Do not write personal details.',
        examples: ['How many soldiers fell on October 7?', 'How many children were murdered?', 'How many couples were killed together?'],
        wait: 'Checking the data...', file: 'Download Excel file', rows: 'rows', map: 'Show on the map', table: 'Show in the table',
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
    const about = el('button', { type: 'button', textContent: '?', title: T.about });
    about.setAttribute('aria-label', T.about);
    const close = el('button', { type: 'button', textContent: '−', title: T.close });
    close.setAttribute('aria-label', T.close);
    const panel = el('div', { id: 'ai-panel', dir: he ? 'rtl' : 'ltr' },
        el('div', { id: 'ai-head' }, el('b', { textContent: T.title }), fresh, about, close), log, form);
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', T.title);
    const opener = el('button', { id: 'ai-open', type: 'button', textContent: T.open });

    function say(node) { log.append(node); log.scrollTop = log.scrollHeight; return node; }

    // The "?" button shows or hides the model, as the Worker reports it, and the guide.
    let info = null;
    async function showAbout() {
        if (info?.isConnected) { info.remove(); return; }
        const model = el('div');
        info = say(el('div', { className: 'ai-note' }, model,
            el('a', { href: GUIDE, target: '_blank', rel: 'noopener', textContent: T.guide })));
        try {
            const name = (await (await fetch(endpoint)).json()).model;
            if (name) model.append(T.model, el('bdi', { textContent: name }));
            log.scrollTop = log.scrollHeight;
        } catch (e) { /* the link is shown without the model */ }
    }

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
        const text = (b.page === 'map' ? T.map : T.table) + (b.place ? '' : ' (' + b.shown + ')');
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

    function fileButton(b, question) {
        const button = el('button', { type: 'button', className: 'ai-chip', textContent: T.file + ' (' + b.shown + ' ' + T.rows + ')', onclick: async () => {
            button.disabled = true;
            try {
                const file = peopleFile(b.people, b.filters, question, he);
                const url = URL.createObjectURL(await file.blob);
                const a = el('a', { href: url, download: file.name });
                document.body.append(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 60000);
            } catch (e) {
                console.warn('ai_chat', e);
                say(el('div', { className: 'ai-note', textContent: T.fail }));
            }
            button.disabled = false;
        } });
        return button;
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
                const key = b.file ? 'file' + b.people.map(p => p.pid) : b.page + b.query;
                if (seen.has(key)) return;
                seen.add(key);
                node.append(b.file ? fileButton(b, question) : viewButton(b));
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
    about.onclick = showAbout;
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
