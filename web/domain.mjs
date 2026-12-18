import { searchCenters, searchRadius, visitKey } from './config.mjs';

function inRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [x, y] = ring[i];
    const [previousX, previousY] = ring[j];
    if ((y > lat) !== (previousY > lat) &&
        lon < (previousX - x) * (lat - y) / (previousY - y) + x) {
      inside = !inside;
    }
  }
  return inside;
}

export function districtAt(boundaries, lat, lon) {
  return boundaries.features.find(({ geometry }) => {
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    return polygons.some(([outer, ...holes]) =>
      inRing(lon, lat, outer) && !holes.some(hole => inRing(lon, lat, hole)));
  })?.properties;
}

export function distanceInMeters(lat, lon, targetLat, targetLon) {
  const rad = Math.PI / 180;
  const a = Math.sin((targetLat - lat) * rad / 2) ** 2 +
    Math.cos(lat * rad) * Math.cos(targetLat * rad) * Math.sin((targetLon - lon) * rad / 2) ** 2;
  return 12742000 * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function loadDiscoveries(storage, key, visits) {
  const discoveries = new Map([...visits].map(id => [id, null]));
  const saved = JSON.parse(storage.getItem(key) ?? '[]');
  const entries = Array.isArray(saved) ? saved.map(id => [id, null]) : Object.entries(saved ?? {});
  for (const [key, day] of entries) {
    const id = Number(key);
    if (Number.isSafeInteger(id) && id > 0) {
      discoveries.set(id, /^\d{4}-\d{1,2}-\d{1,2}$/.test(day) ? day : null);
    }
  }
  return discoveries;
}

export function discoveryProgress(discoveries, today) {
  const days = new Map();
  for (const day of discoveries.values()) {
    if (day !== null) days.set(day, (days.get(day) ?? 0) + 1);
  }
  return {
    today: days.get(today) ?? 0,
    daysWithTen: [...days.values()].filter(count => count >= 10).length,
    level: Math.floor(discoveries.size / 100) + 1,
    intoLevel: discoveries.size % 100,
  };
}

export const packSize = 10;
export const packPrice = 10;
const discoveryCoins = 5;

export function loadUnlockedPlaces(storage, key) {
  const values = JSON.parse(storage.getItem(key) ?? '[]');
  return new Set(Array.isArray(values) ? values.filter(id => Number.isSafeInteger(id) && id > 0) : []);
}

export function coinBalance(unlocked, discovered, revisitCoins = 0) {
  const earned = [...unlocked].filter(id => discovered.has(id)).length * discoveryCoins;
  return packPrice + earned + revisitCoins - (unlocked.size / packSize) * packPrice;
}

export function lockedPlaces(places, unlocked, discovered) {
  return places.filter(place => !unlocked.has(place.id) && !discovered.has(place.id));
}

export function nearestPack(places, unlocked, discovered, lat, lon) {
  return lockedPlaces(places, unlocked, discovered)
    .map(place => ({ id: place.id, distance: distanceInMeters(lat, lon, place.lat, place.lon) }))
    .sort((a, b) => a.distance - b.distance || a.id - b.id)
    .slice(0, packSize).map(place => place.id);
}

export function revisitCoins(ledger) {
  return [...ledger.values()].reduce((total, entry) => total + entry.coins, 0);
}

export function createRevisitTracker(places, config) {
  let previousTime = -Infinity;
  let previousId;
  let consecutive = 0;
  return (ledger, discovered, fix, today, inArea) => {
    if (fix.time <= previousTime) return undefined;
    if (fix.time - previousTime > config.maximumFixGapMillis) consecutive = 0;
    previousTime = fix.time;
    if (!(fix.accuracy > 0 && fix.accuracy <= config.maximumAccuracyMeters)) {
      consecutive = 0;
      return undefined;
    }
    const updated = new Map(ledger);
    let changed = false;
    let closest;
    let nearest = Infinity;
    for (const place of places) {
      if (!discovered.has(place.id)) continue;
      const distance = distanceInMeters(fix.lat, fix.lon, place.lat, place.lon);
      const entry = ledger.get(place.id) ?? { armed: false, lastDay: '', coins: 0 };
      if (distance - fix.accuracy > config.revisitExitMeters && !entry.armed) {
        updated.set(place.id, { ...entry, armed: true });
        changed = true;
      }
      if (distance < nearest || (distance === nearest && place.id < closest?.id)) {
        nearest = distance;
        closest = place;
      }
    }
    const entry = updated.get(closest?.id);
    let rewarded;
    if (inArea && nearest <= config.radiusMeters && entry?.armed) {
      consecutive = closest.id === previousId ? consecutive + 1 : 1;
      previousId = closest.id;
      if (consecutive >= config.requiredFixes) {
        const firstDay = discovered.get(closest.id)?.split('-').map(part => part.padStart(2, '0')).join('-') ?? '';
        const earned = today > firstDay && today > entry.lastDay;
        updated.set(closest.id, { armed: false, lastDay: earned ? today : entry.lastDay, coins: entry.coins + Number(earned) });
        if (earned) rewarded = closest;
        changed = true;
        consecutive = 0;
      }
    } else consecutive = 0;
    return changed ? { updated, rewarded } : undefined;
  };
}

export function createTour(places, boundaries, config, onDiscover = () => {}, canDiscover = () => true) {
  const revealed = new Set();
  let seen = new Map();
  const notified = new Set();
  let previousTime = -Infinity;
  let previousId;
  let consecutive = 0;
  let lastNotice = -Infinity;
  let running = true;
  return {
    stop() { running = false; },
    sample({ lat, lon, accuracy, time }, visited) {
      if (!running || !Number.isFinite(time) || time <= previousTime) return undefined;
      if (time - previousTime > config.maximumFixGapMillis) {
        consecutive = 0;
        seen.clear();
      }
      previousTime = time;
      const eligible = Number.isFinite(accuracy) && accuracy > 0 &&
        accuracy <= config.maximumAccuracyMeters && districtAt(boundaries, lat, lon);
      const nearby = eligible ? places
        .filter(place => canDiscover(place.id))
        .map(place => ({ place, distance: distanceInMeters(lat, lon, place.lat, place.lon) }))
        .filter(({ distance }) => distance <= config.radiusMeters)
        .sort((a, b) => a.distance - b.distance || a.place.id - b.place.id) : [];
      const nextSeen = new Map();
      for (const { place } of nearby.slice(0, 1)) {
        if (revealed.has(place.id)) continue;
        const count = (seen.get(place.id) ?? 0) + 1;
        if (count < config.requiredFixes) nextSeen.set(place.id, count);
        else {
          revealed.add(place.id);
          onDiscover(place);
        }
      }
      seen = nextSeen;
      const closest = nearby[0]?.place;
      const nearest = closest && !visited.has(closest.id) && !notified.has(closest.id) ? closest : undefined;
      if (!nearest) {
        previousId = undefined;
        consecutive = 0;
        return undefined;
      }
      consecutive = nearest.id === previousId ? consecutive + 1 : 1;
      previousId = nearest.id;
      if (consecutive < config.requiredFixes || notified.size >= config.maximumNotices ||
          time - lastNotice < config.minimumIntervalMillis) return undefined;
      notified.add(nearest.id);
      lastNotice = time;
      consecutive = 0;
      return nearest;
    },
  };
}

export function loadVisits(storage) {
  const rows = JSON.parse(storage.getItem(visitKey) ?? '[]');
  return new Set(Array.isArray(rows) ? rows.filter(id => Number.isSafeInteger(id) && id > 0) : []);
}

export function saveVisits(storage, visits) {
  storage.setItem(visitKey, JSON.stringify([...visits]));
}

export async function searchCandidates(places, boundaries, fetcher = fetch) {
  const seen = new Set(places.map(place => place.id));
  const jobs = searchCenters.map(async ([lat, lon]) => {
    const uri = new URL('https://de.wikipedia.org/w/api.php');
    uri.search = new URLSearchParams({
      action: 'query', list: 'geosearch', gscoord: lat + '|' + lon, gsradius: searchRadius,
      gslimit: 100, gsnamespace: 0, format: 'json', origin: '*',
    });
    const response = await fetcher(uri, { signal: AbortSignal.timeout(8000), referrerPolicy: 'no-referrer' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const data = await response.json();
    if (!Array.isArray(data.query?.geosearch)) throw new Error('GeoSearch-Antwort fehlt');
    return data.query.geosearch;
  });
  const results = await Promise.allSettled(jobs);
  const hits = [];
  let failed = 0;
  for (const result of results) {
    if (result.status === 'rejected') { failed++; continue; }
    for (const { pageid, title, lat, lon } of result.value) {
      if (seen.has(pageid) || !districtAt(boundaries, lat, lon)) continue;
      seen.add(pageid);
      hits.push({ pageid, title, lat, lon });
    }
  }
  hits.sort((a, b) => a.title.localeCompare(b.title, 'de'));
  return { hits, failed };
}

export function* simulationSamples(places) {
  const west = places.find(place => place.id === 1351710);
  const east = places.find(place => place.id === 4566470);
  const fix = (lat, lon, accuracy, seconds, label) => ({ lat, lon, accuracy, time: seconds * 1000, label });
  yield fix(51.0487, 13.7724, 8, 0, 'Außerhalb des Testgebiets');
  yield fix(west.lat, west.lon, 75, 120, 'Herz-Jesu-Kirche · ungenaues GPS');
  yield fix(west.lat, west.lon, 9, 126, 'Herz-Jesu-Kirche · erster genauer Punkt');
  yield fix(west.lat, west.lon + 0.00002, 8, 132, 'Herz-Jesu-Kirche · zweiter genauer Punkt');
  yield fix(west.lat, west.lon, 8, 138, 'Herz-Jesu-Kirche · Kontrollpunkt');
  yield fix(51.0437, 13.7884, 8, 470, 'Auf dem Weg Richtung Ernemann-Werke');
  yield fix(east.lat, east.lon, 8, 1120, 'Ernemann-Werke · erster genauer Punkt');
  yield fix(east.lat - 0.00002, east.lon, 8, 1126, 'Ernemann-Werke · zweiter genauer Punkt');
  yield fix(east.lat, east.lon, 8, 1132, 'Ernemann-Werke · Kontrollpunkt');
}
