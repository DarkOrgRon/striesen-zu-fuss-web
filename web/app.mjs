import { searchCenters, tiles } from './config.mjs';
import { coinBalance, createRevisitTracker, revisitCoins, lockedPlaces, loadUnlockedPlaces, nearestPack, packPrice, packSize, createTour, discoveryProgress, distanceInMeters, districtAt, loadDiscoveries, loadVisits, saveVisits, searchCandidates, simulationSamples } from './domain.mjs';
import { localDay, mountSteps } from './steps.mjs';

const element = id => document.getElementById(id);
const review = new URLSearchParams(location.search).get('datenpruefung') === '1';
const revealKey = 'striesen-zu-fuss:discovered:v1';
const unlockKey = 'striesen-zu-fuss:unlocked:v1';
const revisitKey = 'striesen-zu-fuss:revisits:v1';
const resetKey = 'striesen-zu-fuss:reset:v1';
const read = async file => {
  const response = await fetch('data/' + file);
  if (!response.ok) throw new Error(file);
  return response.json();
};

const stopSteps = mountSteps(element);
let stopLocation = () => {};

let openMap = () => {};
const resetDialog = element('reset-dialog');
element('reset-progress').hidden = review;
element('reset-progress').onclick = () => resetDialog.showModal();
element('confirm-reset').onclick = async () => {
  const button = element('confirm-reset');
  button.disabled = true;
  try {
    stopSteps();
    stopLocation();
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('striesen-zu-fuss:') && key !== resetKey) localStorage.removeItem(key);
    }
    localStorage.setItem(resetKey, String(Date.now()));
    await globalThis.caches?.delete('striesen-photos-v1').catch(() => {});
    history.replaceState(null, '', location.pathname + location.search + '#heute');
    location.reload();
  } catch {
    element('reset-status').textContent = 'App-Daten konnten nicht vollständig gelöscht werden.';
    button.disabled = false;
  }
};
window.addEventListener('storage', event => { if (event.key === resetKey) location.reload(); });
function updateView() {
  const tabs = { heute: 'tab-today', erfolge: 'tab-achievements', karte: 'tab-map' };
  const page = Object.hasOwn(tabs, location.hash.slice(1)) ? location.hash.slice(1)
    : (review ? 'karte' : 'heute');
  for (const [section, tab] of Object.entries(tabs)) {
    element(section).hidden = page !== section;
    if (page === section) element(tab).setAttribute('aria-current', 'page');
    else element(tab).removeAttribute('aria-current');
  }
  element('unlock-panel').hidden = review || page === 'erfolge';
  if (page === 'karte') openMap();
}
window.addEventListener('hashchange', updateView);
updateView();

async function initialize() {
  const [{ places }, boundaries, config] = await Promise.all([
    read('places.v1.json'), read('striesen.v1.geojson'), read('tour.v1.json'),
  ]);
  let visits = new Set();
  try { visits = loadVisits(localStorage); } catch { /* Continue without visit storage. */ }
  let revealed = new Map([...visits].map(id => [id, null]));
  try { revealed = loadDiscoveries(localStorage, revealKey, visits); }
  catch { /* Keep saved visits visible even when discovery storage is unavailable. */ }

  let unlocked = new Set();
  try { unlocked = loadUnlockedPlaces(localStorage, unlockKey); } catch { /* Continue without unlock storage. */ }
  function loadRevisits() {
    try { return new Map(JSON.parse(localStorage.getItem(revisitKey) ?? '[]')); }
    catch { return new Map(); }
  }
  let revisits = loadRevisits();
  let trackRevisits = createRevisitTracker(places, config);
  let purchaseFix;
  let buying = false;
  let map;
  let overview;
  let liveMarker;
  let lastFix;
  const markers = new Map();
  let selectedCategory = '';
  let selectedTopic = '';
  const categories = [...new Set(places.map(place => place.category))].sort((a, b) => a.localeCompare(b, 'de'));
  const mapStatus = element('map-status');
  const dialog = element('place-dialog');
  const walkStatus = element('walk-status');
  const walkNotices = element('walk-notices');
  let active;
  let watch;
  let locationBlocked = false;
  let tour;
  let simulationTimer;
  let simulatedPosition;
  let simulationTour;

  function setMapMessage(message) {
    mapStatus.hidden = !message;
    mapStatus.textContent = message;
  }

  function markerIcon(visited, locked) {
    return L.divIcon({
      className: 'map-marker' + (visited ? ' visited' : locked ? ' locked' : ''),
      html: visited ? '✓' : locked ? '○' : '•', iconSize: [31, 31], iconAnchor: [15, 15],
    });
  }

  function updateDistance() {
    const distance = element('detail-distance');
    distance.hidden = !lastFix || !active;
    if (distance.hidden) return;
    const [lat, lon] = lastFix;
    const meters = distanceInMeters(lat, lon, active.lat, active.lon);
    distance.textContent = meters < 10 ? 'Du bist am Ziel.' : 'Ca. ' + Math.round(meters / 10) * 10 + ' m Luftlinie';
  }

  function openPlace(place) {
    if (active?.id !== place.id) selectedTopic = '';
    active = place;
    const district = districtAt(boundaries, place.lat, place.lon);
    const locked = !review && !revealed.has(place.id);
    element('detail-meta').textContent = place.category + ' · ' + district.bez;
    element('detail-title').textContent = place.name;
    element('detail-meeting').textContent = place.meeting;
    element('detail-locked').hidden = !locked;
    renderSpotContent(place, locked);
    element('detail-sources').hidden = locked;
    if (locked) element('detail-source').removeAttribute('href');
    else element('detail-source').href = place.source;
    updateDistance();
    updateVisitButton();
    if (!dialog.open) dialog.showModal();
  }

  function choice(label, selected, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.setAttribute('aria-pressed', String(selected));
    button.onclick = action;
    return button;
  }

  function renderSpotContent(place, locked) {
    const photo = element('detail-photo');
    const image = photo.querySelector('img');
    const credit = photo.querySelector('figcaption');
    const status = element('detail-photo-status');
    photo.hidden = locked || !place.photo;
    credit.replaceChildren();
    if (photo.hidden) {
      status.hidden = true;
      image.removeAttribute('src');
    } else {
      const src = 'data/' + place.photo.file;
      if (image.getAttribute('src') !== src) {
        image.hidden = true;
        status.hidden = false;
        status.textContent = 'Foto wird geladen …';
        image.onload = () => { image.hidden = false; status.hidden = true; };
        image.onerror = () => {
          image.hidden = true;
          status.textContent = 'Foto gerade nicht verfügbar.';
          image.removeAttribute('src');
        };
        image.src = src;
      }
      image.alt = place.name;
      const source = document.createElement('a');
      source.href = place.photo.source;
      source.textContent = place.photo.author;
      const license = document.createElement('a');
      license.href = place.photo.licenseUrl;
      license.textContent = place.photo.license;
      credit.append(source, ' · ', license);
    }
    const filters = element('detail-themes');
    const details = element('detail-excerpt');
    const topics = place.topics ?? [];
    filters.hidden = locked || topics.length === 0;
    details.hidden = locked;
    filters.replaceChildren();
    details.replaceChildren();
    if (locked) return;
    if (!topics.length) { details.textContent = '„' + place.excerpt + '“'; return; }
    for (const name of ['', ...topics.map(topic => topic.name)]) {
      filters.append(choice(name || 'Alle', selectedTopic === name, () => {
        selectedTopic = name;
        renderSpotContent(place, false);
        [...filters.children].find(button => button.getAttribute('aria-pressed') === 'true')?.focus();
      }));
    }
    for (const topic of topics.filter(topic => !selectedTopic || topic.name === selectedTopic)) {
      const section = document.createElement('section');
      const heading = document.createElement('h3');
      heading.textContent = topic.name;
      const text = document.createElement('p');
      text.textContent = topic.text;
      const source = document.createElement('a');
      source.textContent = 'Quelle';
      source.href = topic.source;
      section.append(heading, text, source);
      details.append(section);
    }
  }

  function updateVisitButton() {
    const button = element('mark-visited');
    button.hidden = review || !revealed.has(active.id);
    button.disabled = visits.has(active.id);
    button.textContent = button.disabled ? '✓ Besucht' : 'Besucht';
  }

  function refreshPlaces() {
    const rows = places.map(place => {
      if (!review && !unlocked.has(place.id) && !revealed.has(place.id)) {
        markers.get(place.id)?.remove();
        return null;
      }
      const visited = visits.has(place.id);
      const locked = !review && !revealed.has(place.id);
      const description = visited ? 'Besucht' : review ? 'Geprüft' : locked ? 'Ziel' : 'Entdeckt';
      if (map) {
        let marker = markers.get(place.id);
        if (!marker) {
          marker = L.marker([place.lat, place.lon], { icon: markerIcon(visited, locked), title: place.name });
          marker.on('click', () => openPlace(place)).bindTooltip(place.name, { direction: 'top', offset: [0, -13] });
          markers.set(place.id, marker);
        } else marker.setIcon(markerIcon(visited, locked));
        const showMarker = !selectedCategory || place.category === selectedCategory;
        if (showMarker && !map.hasLayer(marker)) marker.addTo(map);
        if (!showMarker && map.hasLayer(marker)) marker.remove();
        marker.getElement()?.setAttribute('aria-label', place.name + ', ' + description.toLocaleLowerCase('de'));
      }
      if (locked || (selectedCategory && place.category !== selectedCategory)) return null;
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'place-row';
      const name = document.createElement('span');
      name.textContent = place.name;
      const category = document.createElement('small');
      category.textContent = place.category;
      name.append(category);
      const status = document.createElement('span');
      status.className = 'row-status' + (visited ? ' visited' : locked ? ' locked' : '');
      status.textContent = visited ? '✓ ' + description : description;
      row.append(name, status);
      row.onclick = () => openPlace(place);
      return row;
    });

    const discoveries = rows.filter(Boolean);
    const list = element('places');
    list.replaceChildren(...discoveries);
    if (!discoveries.length) {
      const empty = document.createElement('p');
      empty.textContent = 'Neue Entdeckungen erscheinen nach deiner Ankunft hier.';
      list.append(empty);
    }
    const badges = element('visit-badges');
    badges.replaceChildren();
    for (const category of categories) {
      const inCategory = places.filter(place => place.category === category);
      const earns = inCategory.filter(place => visits.has(place.id)).length;
      const tile = document.createElement('div');
      tile.className = 'visit-badge' + (earns ? ' earned' : '');
      const title = document.createElement('strong');
      title.textContent = category;
      const progress = document.createElement('small');
      const tiers = [1, 2, 5].filter(threshold => threshold <= inCategory.length);
      const tier = tiers.filter(threshold => earns >= threshold).length;
      const next = tiers.find(threshold => earns < threshold);
      progress.textContent = (tier ? '★ ' + tier + ' · ' : '') +
        (next ? earns + ' / ' + next + ' für die nächste Stufe' : earns + ' besucht · alle Stufen');
      tile.append(title, progress);
      badges.append(tile);
    }
  }

  function setPosition(point) {
    lastFix = point;
    element('map-locate').disabled = !point;
    if (dialog.open) updateDistance();
    if (!map) return;
    if (!point) {
      if (liveMarker) map.removeLayer(liveMarker);
      liveMarker = undefined;
    } else if (liveMarker) liveMarker.setLatLng(point);
    else liveMarker = L.circleMarker(point, { radius: 7, color: '#235dbb', fillOpacity: 1 })
      .addTo(map).bindTooltip('Dein Standort');
  }

  for (const category of ['', ...categories]) {
    const chip = choice(category || 'Alle', !category, () => {
      selectedCategory = category;
      for (const item of element('map-categories').children) item.setAttribute('aria-pressed', String(item === chip));
      refreshPlaces();
    });
    element('map-categories').append(chip);
  }

  openMap = () => {
    if (map) { map.invalidateSize(); return; }
    map = L.map('map', { zoomControl: false, scrollWheelZoom: false, zoomSnap: 0.25, minZoom: 12, maxZoom: tiles.maxZoom });
    L.control.zoom({ zoomInTitle: 'Karte vergrößern', zoomOutTitle: 'Karte verkleinern' }).addTo(map);
    const imagery = L.tileLayer(tiles.url, tiles);
    imagery.on('tileerror', () => setMapMessage('Hintergrundkarte teilweise nicht erreichbar. Deine entdeckten Orte bleiben verfügbar.'));
    imagery.on('loading', () => setMapMessage(''));
    imagery.addTo(map);
    const area = L.geoJSON(boundaries, {
      style: { color: '#315746', fillColor: '#76987a', fillOpacity: 0.09, weight: 2, dashArray: '5 5' },
    }).addTo(map);
    overview = () => map.fitBounds(area.getBounds(), { padding: [28, 28] });
    overview();
    element('overview').disabled = false;
    element('overview').onclick = overview;
    element('map-locate').onclick = () => { if (lastFix) map.setView(lastFix, 17); };
    refreshPlaces();
    setPosition(lastFix);
  };

  const purchaseButton = element('unlock-nearby');
  const purchaseStatus = element('unlock-status');
  function renderUnlock() {
    const balance = coinBalance(unlocked, revealed, revisitCoins(revisits));
    element('coin-balance').textContent = balance + (balance === 1 ? ' Coin' : ' Coins');
    const enoughPlaces = lockedPlaces(places, unlocked, revealed).length >= packSize;
    purchaseButton.disabled = buying || balance < packPrice || !enoughPlaces;
    const hint = element('unlock-hint');
    hint.textContent = !enoughPlaces ? 'Im Testgebiet sind weniger als 10 neue Ziele verfügbar.'
      : balance < packPrice ? 'Entdecke freigeschaltete Ziele, um weitere Coins zu sammeln.' : '';
    hint.hidden = !hint.textContent;
  }

  function purchasePack() {
    const currentUnlocks = loadUnlockedPlaces(localStorage, unlockKey);
    const currentDiscoveries = loadDiscoveries(localStorage, revealKey, loadVisits(localStorage));
    for (const [id, day] of revealed) if (!currentDiscoveries.has(id)) currentDiscoveries.set(id, day);
    if (coinBalance(currentUnlocks, currentDiscoveries, revisitCoins(loadRevisits())) < packPrice) return;
    if (lockedPlaces(places, currentUnlocks, currentDiscoveries).length < packSize) return;
    const age = purchaseFix ? Date.now() - purchaseFix.time : Infinity;
    if (age < 0 || age > config.maximumFixAgeMillis || !purchaseFix ||
        !(purchaseFix.accuracy > 0 && purchaseFix.accuracy <= config.maximumAccuracyMeters)) {
      purchaseStatus.textContent = locationBlocked ? 'Erlaube den genauen Standort im Browser.'
        : 'Warte auf einen aktuellen, genauen Standort und versuche es erneut.';
      return;
    }
    const { lat, lon } = purchaseFix;
    if (!districtAt(boundaries, lat, lon)) {
      purchaseStatus.textContent = 'Zum Freischalten musst du im Testgebiet sein.';
      return;
    }
    const pack = nearestPack(places, currentUnlocks, currentDiscoveries, lat, lon);
    const updated = new Set([...currentUnlocks, ...pack]);
    localStorage.setItem(unlockKey, JSON.stringify([...updated]));
    unlocked = updated;
    revealed = currentDiscoveries;
    selectedCategory = '';
    for (const [index, chip] of [...element('map-categories').children].entries()) {
      chip.setAttribute('aria-pressed', String(index === 0));
    }
    refreshPlaces();
    renderDiscoveryProgress();
    purchaseStatus.textContent = '10 Ziele in deiner Nähe freigeschaltet.';
    if (location.hash !== '#karte') location.hash = 'karte';
    else openMap();
  }
  purchaseButton.onclick = async () => {
    if (buying) return;
    buying = true;
    purchaseButton.disabled = true;
    try {
      if (navigator.locks) await navigator.locks.request(unlockKey, purchasePack);
      else purchasePack();
    } catch { purchaseStatus.textContent = 'Die Freischaltung konnte nicht gespeichert werden.'; }
    finally { buying = false; renderUnlock(); }
  };
  window.addEventListener('storage', event => {
    if (![unlockKey, revealKey, revisitKey].includes(event.key)) return;
    try {
      unlocked = loadUnlockedPlaces(localStorage, unlockKey);
      revealed = loadDiscoveries(localStorage, revealKey, loadVisits(localStorage));
      revisits = loadRevisits();
      refreshPlaces();
      renderDiscoveryProgress();
      renderUnlock();
    } catch { /* The open app can continue with its current catalogue. */ }
  });

  function renderDiscoveryProgress() {
    const today = localDay(new Date());
    const progress = discoveryProgress(revealed, today);
    element('today-discovery-progress').textContent = progress.today + ' von 10 neuen Orten heute';
    element('today-discovery-meter').value = progress.today;
    element('discovery-total').textContent = revealed.size + (revealed.size === 1 ? ' Ort' : ' Orte') +
      ' insgesamt entdeckt · ' + (100 - progress.intoLevel) + ' bis zum nächsten Level';
    element('discovery-level').textContent = 'Entdecker-Level ' + progress.level;
    element('discovery-level-progress').value = progress.intoLevel;
    element('discovery-days').textContent = progress.daysWithTen +
      (progress.daysWithTen === 1 ? ' Tag' : ' Tage') + ' mit mindestens 10 neuen Orten';
    const rows = places.filter(place => revealed.get(place.id) === today).map(place => {
      const row = choice(place.name, false, () => openPlace(place));
      row.removeAttribute('aria-pressed');
      row.className = 'place-row';
      return row;
    });
    element('today-discoveries').replaceChildren(...rows);
  }

  function unlock(place) {
    if (revealed.has(place.id)) return;
    const today = localDay(new Date());
    revealed.set(place.id, today);
    try {
      const stored = loadDiscoveries(localStorage, revealKey, visits);
      for (const [id, day] of revealed) if (!stored.has(id)) stored.set(id, day);
      localStorage.setItem(revealKey, JSON.stringify(Object.fromEntries(stored)));
      revealed = stored;
    } catch { walkStatus.textContent = 'Ort entdeckt. Der Browser kann deinen Fund nicht dauerhaft speichern.'; }
    renderDiscoveryProgress();
    renderUnlock();
    refreshPlaces();
    if (dialog.open && active?.id === place.id) openPlace(place);
  }

  function addNotice(parent, place, label) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'notice';
    item.textContent = label + place.name;
    item.onclick = () => openPlace(place);
    parent.append(item);
  }

  function pauseDiscovery() {
    if (watch !== undefined) navigator.geolocation.clearWatch(watch);
    watch = undefined;
    purchaseFix = undefined;
    trackRevisits = createRevisitTracker(places, config);
    setPosition(undefined);
  }

  stopLocation = () => { pauseDiscovery(); tour?.stop(); };

  function startDiscovery() {
    if (review || document.hidden || watch !== undefined || locationBlocked) return;
    if (!navigator.geolocation) {
      walkStatus.textContent = 'Standort nicht verfügbar. Die Karte zeigt weiterhin alle Ziele.';
      return;
    }
    tour ??= createTour(places, boundaries, config, unlock, id => unlocked.has(id));
    walkStatus.textContent = 'Standort wird ermittelt …';
    try {
      watch = navigator.geolocation.watchPosition(({ coords, timestamp }) => {
        if (!tour || watch === undefined || document.hidden) return;
        const age = Date.now() - timestamp;
        if (age < 0 || age > config.maximumFixAgeMillis) return;
        const { latitude: lat, longitude: lon, accuracy } = coords;
        purchaseFix = { lat, lon, accuracy, time: timestamp };
        const inArea = districtAt(boundaries, lat, lon);
        setPosition([lat, lon]);
        walkStatus.textContent = !inArea ? 'Du bist außerhalb des Testgebiets.'
          : accuracy > config.maximumAccuracyMeters ? 'GPS ist noch zu ungenau.'
          : 'Ortserkennung aktiv.';
        const today = localDay(new Date()).split('-').map(part => part.padStart(2, '0')).join('-');
        const result = trackRevisits(revisits, revealed, purchaseFix, today, Boolean(inArea));
        if (result) {
          try {
            localStorage.setItem(revisitKey, JSON.stringify([...result.updated]));
            revisits = result.updated;
            if (result.rewarded) {
              purchaseStatus.textContent = '+1 Coin für deinen Wiederbesuch bei „' + result.rewarded.name + '“.';
              renderUnlock();
            }
          } catch { purchaseStatus.textContent = 'Wiederbesuch konnte nicht gespeichert werden.'; }
        }
        const event = tour.sample({ lat, lon, accuracy, time: timestamp }, visits);
        if (event) {
          navigator.vibrate?.([180, 90, 180]);
          addNotice(walkNotices, event, 'Entdeckt · ');
        }
      }, error => {
        if (error.code === 1) {
          locationBlocked = true;
          pauseDiscovery();
          walkStatus.textContent = 'Standortzugriff abgelehnt. Auf der Karte bleiben die Ziele sichtbar.';
        } else walkStatus.textContent = 'Warte auf einen Standortpunkt.';
      }, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
    } catch {
      pauseDiscovery();
      walkStatus.textContent = 'Standort nicht verfügbar. Auf der Karte bleiben die Ziele sichtbar.';
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pauseDiscovery();
    else startDiscovery();
  });
  window.addEventListener('pageshow', startDiscovery);
  window.addEventListener('pagehide', () => {
    pauseDiscovery();
    tour?.stop();
    tour = undefined;
  });
  startDiscovery();
  element('mark-visited').onclick = () => {
    if (review || !revealed.has(active.id)) return;
    const updated = new Set([...visits, active.id]);
    try { saveVisits(localStorage, updated); }
    catch { element('mark-visited').textContent = 'Speichern fehlgeschlagen · erneut versuchen'; return; }
    visits = updated;
    refreshPlaces();
    updateVisitButton();
  };

  if (review) {
    element('review-tools').hidden = false;
    walkStatus.textContent = 'Datenprüfung aktiv.';
    const start = element('simulate');
    const stop = element('stop-sim');
    function endSimulation(message) {
      clearInterval(simulationTimer);
      simulationTour?.stop();
      if (simulatedPosition) map.removeLayer(simulatedPosition);
      simulatedPosition = undefined;
      start.disabled = false;
      stop.disabled = true;
      element('simulation-status').textContent = message;
    }
    stop.onclick = () => endSimulation('Simulation gestoppt.');
    start.onclick = () => {
      simulationTour = createTour(places, boundaries, config);
      const samples = simulationSamples(places);
      const events = element('simulation-events');
      events.replaceChildren();
      start.disabled = true;
      stop.disabled = false;
      overview();
      function advance() {
        const { value: sample, done } = samples.next();
        if (done) { endSimulation('Simulation beendet.'); return; }
        const point = [sample.lat, sample.lon];
        if (!simulatedPosition) simulatedPosition = L.circleMarker(point, { radius: 8, color: '#633f9d', fillOpacity: 1 })
          .addTo(map).bindTooltip('Simulation', { permanent: true });
        simulatedPosition.setLatLng(point);
        element('simulation-status').textContent = 'Simulation · ' + sample.label;
        const event = simulationTour.sample(sample, new Set());
        if (event) {
          const row = document.createElement('li');
          addNotice(row, event, 'Hinweis: ');
          events.append(row);
        }
      }
      advance();
      simulationTimer = setInterval(advance, 900);
    };
    element('discover').onclick = async () => {
      const button = element('discover');
      const status = element('search-status');
      const list = element('candidates');
      button.disabled = true;
      status.textContent = 'Wikipedia wird abgefragt …';
      list.replaceChildren();
      try {
        const { hits, failed } = await searchCandidates(places, boundaries);
        status.textContent = failed === searchCenters.length ? 'Wikipedia nicht erreichbar. Die eingebauten Orte bleiben verfügbar.' :
          hits.length + ' Treffer zur Prüfung.' + (failed ? ' Die Suche war teilweise erreichbar.' : '');
        for (const hit of hits) {
          const row = document.createElement('li');
          const link = document.createElement('a');
          link.href = 'https://de.wikipedia.org/?curid=' + hit.pageid;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.textContent = hit.title;
          row.append(link, ' · ' + districtAt(boundaries, hit.lat, hit.lon).bez + ' · ' + hit.lat.toFixed(5) + ', ' + hit.lon.toFixed(5));
          list.append(row);
        }
      } catch { status.textContent = 'Wikipedia-Suche fehlgeschlagen.'; }
      finally { button.disabled = false; }
    };
  }
  refreshPlaces();
  renderDiscoveryProgress();
  renderUnlock();
  window.addEventListener('hashchange', renderDiscoveryProgress);
  window.addEventListener('pageshow', renderDiscoveryProgress);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) renderDiscoveryProgress();
  });
  let renderedDay = localDay(new Date());
  setInterval(() => {
    const day = localDay(new Date());
    if (day !== renderedDay) {
      renderedDay = day;
      renderDiscoveryProgress();
    }
  }, 30000);
  updateView();
}

initialize().catch(error => {
  console.error(error);
  element('walk-status').textContent = 'Die lokalen Ortsdaten konnten nicht geladen werden.';
  element('map-status').hidden = false;
  element('map-status').textContent = 'Die lokalen Kartendaten konnten nicht geladen werden.';
});
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
