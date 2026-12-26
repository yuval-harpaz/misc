// node test/xlsx.test.mjs <folder> -- writes Excel files as the button does. xlsx.test.py runs and checks it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
const mod = { exports: {} };
vm.runInThisContext('(function (module) {' + fs.readFileSync(path.join(import.meta.dirname, '../../docs/ai_chat.js'), 'utf8') + '\n})')(mod);
const { parseCsv, makeEngine, peopleFile } = mod.exports;
const load = f => parseCsv(fs.readFileSync(path.join(os.homedir(), 'alarms/data', f), 'utf8'));
const run = makeEngine(load('oct7database.csv'), load('oct7database_additional.csv'), load('victims_relationship.csv'));
const files = {
    all: [{ table: 'both', fate: 'any' }, true],
    police: [{ groups: ['police', 'police_off_duty'], date_to: '2023-10-07' }, true],
    captives: [{ fate: 'kidnapped' }, false],
};
for (const [name, [filters, he]] of Object.entries(files)) {
    const b = run('make_file', filters).button;
    const file = peopleFile(b.people, b.filters, '=1+1 <b>"שאלה" & question</b>', he);
    fs.writeFileSync(path.join(process.argv[2], name + '.xlsx'), Buffer.from(await (await file.blob).arrayBuffer()));
}
