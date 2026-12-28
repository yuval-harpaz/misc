"""Builds Excel files with the code of the button and compares every cell with the csv. Needs openpyxl."""
import csv, os, subprocess, sys, tempfile
import openpyxl

here = os.path.dirname(os.path.abspath(__file__))
out = sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp()
os.makedirs(out, exist_ok=True)
subprocess.run(['node', os.path.join(here, 'xlsx.test.mjs'), out], check=True)
data = os.path.expanduser('~/alarms/data/')
rows = {}
for f in ('oct7database.csv', 'oct7database_additional.csv'):
    with open(data + f, encoding='utf-8-sig', newline='') as h:
        rows[f] = list(csv.DictReader(h))
main, extra = rows.values()
police = [r for r in main if r['Event date'] == '2023-10-07' and 'police.gov.il' in r['הנצחה']]
expected = {'all': main + extra, 'police': police, 'captives': [r for r in main if 'kidnapped' in r['Status']]}
bad = 0
for name, want in expected.items():
    book = openpyxl.load_workbook(os.path.join(out, name + '.xlsx'))
    sheet, about = book.worksheets
    head, *got = sheet.iter_rows(values_only=True)
    wrong = 0 if len(got) == len(want) else 1
    for g, w in zip(got, want):
        g = dict(zip(head, g))
        for k, v in w.items():
            v, x = v.strip(), g.get(k)
            same = (x is None and not v) or (float(v) == x if k in ('pid', 'Age') and v and not isinstance(x, str) and x is not None else x == v)
            wrong += not same
    formulas = sum(c.data_type == 'f' for s in book for r in s.iter_rows() for c in r)
    ok = not wrong and not formulas and bool(sheet.sheet_view.rightToLeft) == (name != 'captives')
    bad += not ok
    print('ok  ' if ok else 'FAIL', name, len(got), 'rows, expected', len(want), '| wrong cells', wrong, '| formulas', formulas,
          '|', os.path.getsize(os.path.join(out, name + '.xlsx')) // 1024, 'KB')
sys.exit(bool(bad))
