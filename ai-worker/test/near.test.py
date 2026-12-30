"""Checks people_near against a separate calculation (shapely, haversine) on the public map page. Needs shapely."""
import json, math, os, re, subprocess, sys
from shapely.geometry import Point, Polygon

here = os.path.dirname(os.path.abspath(__file__))
html = open(os.path.join(here, '../../docs/iron_swords_locations.html'), encoding='utf-8').read()
get = lambda name: json.loads(re.search(r'const ' + name + r' = (\[.*\]);', html).group(1))
people = get('PEOPLE')
rings = {g['name_he']: g['ring'] for g in get('POLYGONS')}
point = lambda p: None if p.get('ap') else p.get('red') or p.get('blue')

def metres(a, b):
    f1, f2, dl = math.radians(a[0]), math.radians(b[0]), math.radians(b[1] - a[1])
    h = math.sin((f2 - f1) / 2) ** 2 + math.cos(f1) * math.cos(f2) * math.sin(dl / 2) ** 2
    return 2 * 6371000 * math.asin(math.sqrt(h))

def ring_metres(at, ring):
    k = math.cos(math.radians(at[0])) * 111195
    return Polygon([((x - at[1]) * k, (y - at[0]) * 111195) for x, y in ring]).distance(Point(0, 0))

sample = [p for p in people if point(p)][::12] + [p for p in people if 'poly' in p][::4]
RADIUS = 80
result = json.loads(subprocess.run(['node', os.path.join(here, 'near.test.mjs'),
    json.dumps([{'pid': p['p'], 'radius_m': RADIUS} for p in sample])], check=True, capture_output=True, text=True).stdout)
bad = 0
for p, r in zip(sample, result):
    same = [q for q in people if q is not p and q['d'] == p['d']]
    if point(p):
        want = sorted(metres(point(p), point(q)) for q in same if point(q))
        want = sum(d <= RADIUS for d in want)
        area = sum('poly' in q and not point(q) and ring_metres(point(p), rings[q['poly']]) <= RADIUS for q in same)
        got = (r['within_radius'], r['same_area_total'])
        # people known only to a general place of the same name are added to the second number
        ok = got[0] == want and got[1] >= area
    else:
        area = sum(q.get('poly') == p['poly'] or bool(point(q)) and ring_metres(point(q), rings[p['poly']]) <= RADIUS for q in same)
        ok = r['same_area_total'] == area and 'people' not in r and 'metres' not in json.dumps(r)
    if not ok:
        bad += 1
        print('FAIL', p['p'], r.get('within_radius'), r.get('same_area_total'))
# The same from coordinates, all dates
spots = [point(p) for p in sample if point(p)][::10] + [[31.26295, 34.397678]]
result = json.loads(subprocess.run(['node', os.path.join(here, 'near.test.mjs'),
    json.dumps([{'lat': s[0], 'lon': s[1]} for s in spots])], check=True, capture_output=True, text=True).stdout)
for s, r in zip(spots, result):
    want = sorted(metres(s, point(q)) for q in people if point(q))
    inside = sum(d <= 100 for d in want)
    ok = r['within_radius'] == inside and (inside or abs(r['nearest_outside_the_radius'][0]['metres'] - want[0]) <= 6)
    bad += not ok
    if not ok:
        print('FAIL', s, r['within_radius'], inside)
sample += spots
# Coordinates: the point of the public map for those who have one, nothing for the others
everyone = [p for p in people if 'poly' in p or 'circ' in p] + [p for p in people if point(p)][::12]
result = json.loads(subprocess.run(['node', os.path.join(here, 'near.test.mjs'),
    json.dumps([{'pid': p['p']} for p in everyone])], check=True, capture_output=True, text=True).stdout)
for p, r in zip(everyone, result):
    want = ', '.join(str(x) for x in point(p)) if point(p) else None
    if r.get('coordinates') != want:
        bad += 1
        print('FAIL coordinates', p['p'], r.get('coordinates'), want)
# Around a place by its name, in several wordings, and names that must be refused as too wide or unknown
yellow = [p for p in people if p['loc'] == 'פסטיבל נובה; מכולות צהובות']
want = sum(bool(point(q)) and min(metres(point(y), point(q)) for y in yellow) <= 100 for q in people)
names = ['המכולות הצהובות', 'ליד המכולות הצהובות', 'מכולות צהובות', 'yellow containers']
result = json.loads(subprocess.run(['node', os.path.join(here, 'near.test.mjs'),
    json.dumps([{'place': n} for n in names + ['בארי', 'מגדל אייפל']])], check=True, capture_output=True, text=True).stdout)
for n, r in zip(names, result):
    ok = r.get('within_radius') == want and sum(x['people'] for x in r['by_place']) == want
    bad += not ok
    if not ok:
        print('FAIL place', n, want, str(r)[:300])
if not all('error' in r for r in result[len(names):]):
    bad += 1
    print('FAIL: a place that is too wide or unknown was accepted')
sample += names + ['', '']
# People known only to a town: neighbouring towns must be offered, in km and never in metres
circles = {c['name_he']: c for c in get('CIRCLES')}
towns = [p for p in people if 'circ' in p and not circles[p['circ']].get('general')][::6]
result = json.loads(subprocess.run(['node', os.path.join(here, 'near.test.mjs'),
    json.dumps([{'pid': p['p']} for p in towns])], check=True, capture_output=True, text=True).stdout)
def centre(p):
    c = circles.get(p.get('circ'), {})
    return point(p) or ('circ' in p and not c.get('general') and [c['lat'], c['lon']]) or None
# Only a general place: its centre, or the approximate point of the map
general = lambda q: q.get('red') or q.get('blue') if q.get('ap') else None if 'poly' in q or point(q) else centre(q)
for p, r in zip(towns, result):
    related = lambda q: any(a == b or a.startswith(b + ';') or b.startswith(a + ';') for a, b in [(p['circ'], q.get('circ') or q['loc'])])
    want = sum(q is not p and q['d'] == p['d'] and 'poly' not in q and bool(general(q) or centre(q)) and not related(q)
               and metres(centre(p), general(q) or centre(q)) <= 3000 for q in people)
    got = r.get('other_places_people_total', 0)
    ok = 'people' not in r and '"metres' not in json.dumps(r) and got == want
    bad += not ok
    if not ok:
        print('FAIL town', p['p'], p['circ'], got, want)
sample += towns
# Wide radii, no upper limit: points, whole neighbourhoods inside, neighbourhoods cut by the circle, general places that may overlap
def ring_far(at, ring):
    return max(metres(at, (y, x)) for x, y in ring)
wide = [(s, r) for s in [(32.127397, 34.860118), (31.42, 34.49), (31.53, 34.49), (33.1, 35.4)] for r in (700, 2000, 5000, 10000, 50000, 500000)]
result = json.loads(subprocess.run(['node', os.path.join(here, 'near.test.mjs'),
    json.dumps([{'lat': s[0], 'lon': s[1], 'radius_m': r} for s, r in wide])], check=True, capture_output=True, text=True).stdout)
for (s, radius), r in zip(wide, result):
    areas = [rings[q['poly']] for q in people if 'poly' in q and not point(q)]
    whole = sum(ring_far(s, a) <= radius for a in areas)
    part = sum(ring_metres(s, a) <= radius for a in areas) - whole
    maybe = sum(bool(general(q)) and metres(s, general(q)) <= radius + 3000 for q in people)
    want = (sum(bool(point(q)) and metres(s, point(q)) <= radius for q in people) + whole, part, maybe)
    got = (r['within_radius'], r['same_area_total'], r.get('other_places_people_total', 0))
    listed = sum(x['people'] for x in r['by_place']) + r.get('by_place_left_out', {}).get('people', 0)
    ok = got == want and listed == want[0] and r['radius_m'] == radius and 'radius_was_not_given' not in r
    bad += not ok
    if not ok:
        print('FAIL wide', s, radius, got, want, listed)
sample += wide
nova = [p for p in people if p.get('circ') == 'פסטיבל נובה']
result = json.loads(subprocess.run(['node', os.path.join(here, 'near.test.mjs'),
    json.dumps([{'pid': p['p']} for p in nova])], check=True, capture_output=True, text=True).stdout)
if len(nova) != 16 or not all('nova_note' in r for r in result):
    bad += 1
    print('FAIL nova', len(nova))
print(len(sample) - bad, 'of', len(sample), 'people and points agree')
sys.exit(bool(bad))
