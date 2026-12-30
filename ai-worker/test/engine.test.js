// node test/engine.test.js [path to alarms/data] -- checks the counting against the numbers in oct7database.md
const fs = require('fs'), os = require('os'), path = require('path'), vm = require('vm');
const src = path.join(__dirname, '../../docs/ai_chat.js');
const mod = { exports: {} };
vm.runInThisContext('(function(module){' + fs.readFileSync(src, 'utf8') + '\n})')(mod);
const dir = process.argv[2] || path.join(os.homedir(), 'alarms/data');
const load = f => mod.exports.parseCsv(fs.readFileSync(path.join(dir, f), 'utf8'));
const run = mod.exports.makeEngine(load('oct7database.csv'), load('oct7database_additional.csv'), load('victims_relationship.csv'));
const o9 = { date_to: '2023-10-09' };
const n = (f, k = 'total') => run('count_people', f)[k], r = (f, k) => run('count_relatives', f)[k];
const checks = [
  ['dead', n({}), 2053], ['7 Oct', n({ date_to: '2023-10-07' }), 1193], ['7-9 Oct', n(o9), 1226],
  ['7-9 Oct Gaza', n({ ...o9, fronts: ['Gaza'] }), 1219], ['soldiers 7-9', n({ ...o9, groups: ['soldier_on_duty'] }), 258],
  ['on leave 7 Oct', n({ date_to: '2023-10-07', groups: ['soldier_on_leave'] }), 21],
  ['civilians + off duty 7-9', n({ ...o9, groups: ['civilian', 'soldier_on_leave', 'police_off_duty', 'shin_bet_off_duty'] }), 850],
  ['police on duty', n({ ...o9, groups: ['police'] }), 57], ['police off duty', n({ ...o9, groups: ['police_off_duty'] }), 1],
  ['Shin Bet on duty', n({ groups: ['shin_bet'] }), 5], ['Shin Bet off duty', n({ groups: ['shin_bet_off_duty'] }), 2],
  ['all police, whole war', n({ groups: ['police', 'police_off_duty'] }), 70],
  ['under 18, 7 Oct', n({ date_to: '2023-10-07', age_max: 17 }), 39], ['under 18', n({ age_max: 17 }), 65],
  ['soldiers hit in strip', n({ groups: ['soldier_on_duty'], event_place: 'רצועת עזה' }), 476],
  ['captivity', n({ fate: 'killed_in_captivity' }), 42], ['bodies', n({ fate: 'body_kidnapped' }), 43],
  ['how in captivity', Object.values(n({ fate: 'killed_in_captivity' }, 'how_they_died')).sort((a, b) => b - a).join(), '27,8,3,3,1'],
  ['how, nobody missing', Object.keys(n({ fate: 'killed_in_captivity' }, 'how_they_died')).includes('not known'), false],
  ['kidnapped', n({ fate: 'kidnapped' }), 251], ['accidents', n({ groups: ['soldier_on_duty'], cause: ['תאונה'] }), 60],
  ['friendly fire', n({ groups: ['soldier_on_duty'], cause: ['בשוגג', 'צה"ל'] }), 43],
  ['friendly fire in doubt', n({ groups: ['soldier_on_duty'], cause: ['בשוגג', 'צה"ל'] }, 'in_doubt_not_in_total').people, 1],
  ['rockets', n({ cause: ['רקטה'] }), 121], ['rockets in doubt', n({ cause: ['רקטה'] }, 'in_doubt_not_in_total').people, 1],
  ['rocket or drone, no doubt', n({ cause: ['רקטה', 'כטב"מ'] }, 'in_doubt_not_in_total'), undefined],
  ['gunfire of either kind, no doubt about that', n({ cause: ['ירי'] }, 'in_doubt_not_in_total').people, 2],
  ['sirens', n({ table: 'additional', cause: ['אזעקה'] }), 31], ['both tables', n({ table: 'both' }), 2095],
  ['couples 7-9', r({ relation: 'couples', ...o9 }, 'pairs'), 92], ['couples', r({ relation: 'couples' }, 'pairs'), 99],
  ['parents 7-9', r({ relation: 'parent_child', ...o9 }, 'parents'), 52], ['children 7-9', r({ relation: 'parent_child', ...o9 }, 'children'), 49],
  ['minors 7-9', r({ relation: 'parent_child', ...o9, child_age_max: 17 }, 'children'), 22],
  ['file has all', run('make_file', { ...o9 }).button.people.length, 1226],
  ['no file of suicides', !!run('make_file', { cause: ['התאבדות'] }).error, true],
  ['siblings', r({ relation: 'siblings' }, 'people'), 71], ['families 3+', r({ relation: 'families' }, 'families_with_3_or_more'), 44],
];
let bad = 0;
checks.forEach(([name, got, want]) => { if (got !== want) { bad++; console.log('FAIL', name, 'got', got, 'expected', want); } });
console.log(checks.length - bad + '/' + checks.length + ' passed (expected numbers are of 26 Dec 2026)');
console.log(JSON.stringify(run('show_view', { page: 'map', ...o9, fronts: ['Gaza'], groups: ['soldier_on_duty'] })));
console.log(JSON.stringify(run('show_view', { page: 'map', groups: ['soldier_on_leave'] })));
process.exit(bad ? 1 : 0);
