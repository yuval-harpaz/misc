// Prints people_near for the pids given, as json. near.test.py runs it and checks the answers.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
const docs = path.join(import.meta.dirname, '../../docs');
const mod = { exports: {} };
vm.runInThisContext('(function (module) {' + fs.readFileSync(path.join(docs, 'ai_chat.js'), 'utf8') + '\n})')(mod);
const { parseCsv, parseMap, makeEngine } = mod.exports;
const load = f => parseCsv(fs.readFileSync(path.join(os.homedir(), 'alarms/data', f), 'utf8'));
const run = makeEngine(load('oct7database.csv'), load('oct7database_additional.csv'), load('victims_relationship.csv'),
    async () => parseMap(fs.readFileSync(path.join(docs, 'iron_swords_locations.html'), 'utf8')));
const out = [];
for (const args of JSON.parse(process.argv[2])) out.push(await run('people_near', args));
console.log(JSON.stringify(out));
