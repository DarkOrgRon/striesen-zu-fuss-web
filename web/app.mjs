import { tiles } from './config.mjs';
import { createTour, districtAt, loadVisits, saveVisits, searchCandidates, simulationSamples } from './domain.mjs';

const element = id => document.getElementById(id);
const read = async file => {
  const response = await fetch('data/' + file);
  if (!response.ok) throw new Error(file);
  return response.json();
};

async function initialize() {
  const [{ places }, boundaries, config] = await Promise.all([
    read('places.v1.json'), read('striesen.v1.geojson'), read('tour.v1.json'),
  ]);
  let visits = new Set();
  const storageNotice = document.createElement('span');
  try { visits = loadVisits(localStorage); }
  catch { storageNotice.textContent = 'Der gespeicherte Besuchsstatus konnte nicht gelesen werden.'; }

  const map = L.map('map', { scrollWheelZoom: false, zoomSnap: 0.25, minZoom: 12, maxZoom: tiles.maxZoom });
  const tileNotice = document.createElement('span');
  const locationNotice = document.createElement('span');
  element('map-status').append(storageNotice, locationNotice, tileNotice);
  const imagery = L.tileLayer(tiles.url, tiles);
  imagery.on('tileerror', () => { tileNotice.textContent = 'Hintergrundkarte teilweise nicht erreichbar. Treffpunkte und Grenzen bleiben verfügbar.'; });
  imagery.on('loading', () => { tileNotice.textContent = ''; });
  imagery.addTo(map);
  const area = L.geoJSON(boundaries, {
    style: { color: '#315746', fillColor: '#76987a', fillOpacity: 0.09, weight: 2, dashArray: '5 5' },
    onEachFeature: (feature, layer) => layer.bindTooltip(feature.properties.bez),
  }).addTo(map);
  const overview = () => map.fitBounds(area.getBounds(), { padding: [28, 28] });
  overview();
  element('overview').onclick = overview;

  const dialog = element('place-dialog');
  let active;
  const markers = new Map();
  const markerIcon = visited => L.divIcon({
    className: 'map-marker' + (visited ? ' visited' : ''),
    html: visited ? '✓' : '•', iconSize: [31, 31], iconAnchor: [15, 15],
  });

  function openPlace(place) {
    active = place;
    const district = districtAt(boundaries, place.lat, place.lon);
    element('detail-meta').textContent = place.category + ' · ' + district.bez;
    element('detail-title').textContent = place.name;
    element('detail-meeting').textContent = place.meeting;
    element('detail-excerpt').textContent = '„' + place.excerpt + '“';
    element('detail-source').href = place.source;
    updateVisitButton();
    if (!dialog.open) dialog.showModal();
  }

  function updateVisitButton() {
    const button = element('mark-visited');
    button.disabled = visits.has(active.id);
    button.textContent = button.disabled ? '✓ Besucht' : 'Besucht';
  }

  function refreshPlaces() {
    const rows = places.map(place => {
      const visited = visits.has(place.id);
      markers.get(place.id).setIcon(markerIcon(visited));
      markers.get(place.id).getElement().setAttribute('aria-label', place.name + (visited ? ', besucht' : ', offen'));
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'place-row';
      const name = document.createElement('span');
      name.textContent = place.name;
      const category = document.createElement('small');
      category.textContent = place.category;
      name.append(category);
      const status = document.createElement('span');
      status.className = 'row-status' + (visited ? ' visited' : '');
      status.textContent = visited ? '✓ Besucht' : 'Offen';
      row.append(name, status);
      row.onclick = () => openPlace(place);
      return row;
    });
    element('places').replaceChildren(...rows);
    element('visited-count').textContent = places.filter(place => visits.has(place.id)).length + ' von ' + places.length + ' besucht';
  }

  for (const place of places) {
    const marker = L.marker([place.lat, place.lon], { icon: markerIcon(visits.has(place.id)), title: place.name })
      .addTo(map).on('click', () => openPlace(place));
    marker.bindTooltip(place.name, { direction: 'top', offset: [0, -13] });
    markers.set(place.id, marker);
  }
  refreshPlaces();
  element('mark-visited').onclick = () => {
    const updated = new Set([...visits, active.id]);
    try { saveVisits(localStorage, updated); }
    catch {
      const button = element('mark-visited');
      button.textContent = 'Speichern fehlgeschlagen · erneut versuchen';
      return;
    }
    visits = updated;
    refreshPlaces();
    updateVisitButton();
  };

  let currentLocation;
  element('locate').onclick = () => {
    const status = locationNotice;
    if (!navigator.geolocation) { status.textContent = 'Standort ist hier nicht verfügbar.'; return; }
    element('locate').disabled = true;
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      element('locate').disabled = false;
      const { latitude, longitude } = coords;
      if (currentLocation) map.removeLayer(currentLocation);
      const isInside = districtAt(boundaries, latitude, longitude);
      status.textContent = isInside ? '' : 'Dein Standort liegt außerhalb des Testgebiets.';
      if (!isInside) return;
      currentLocation = L.circleMarker([latitude, longitude], { radius: 7, color: '#235dbb', fillOpacity: 1 })
        .addTo(map).bindTooltip('Dein Standort', { permanent: false });
      // A GPS fix moves only the local overlay. Tile requests are driven by the normal map viewport.
    }, () => {
      element('locate').disabled = false;
      status.textContent = 'Standort abgelehnt oder nicht verfügbar. Die Karte bleibt nutzbar.';
    }, { timeout: 9000, maximumAge: 0 });
  };

  let simulationTimer;
  let simulatedPosition;
  let tour;
  const simStatus = element('simulation-status');
  const simStart = element('simulate');
  const simStop = element('stop-sim');
  function stopSimulation(message) {
    clearInterval(simulationTimer);
    tour?.stop();
    if (simulatedPosition) map.removeLayer(simulatedPosition);
    simulatedPosition = undefined;
    simStart.disabled = false;
    simStop.disabled = true;
    simStatus.textContent = message;
  }
  simStop.onclick = () => stopSimulation('Simulation gestoppt.');
  simStart.onclick = () => {
    tour = createTour(places, boundaries, config);
    const samples = simulationSamples(places);
    const events = element('simulation-events');
    events.replaceChildren();
    simStart.disabled = true;
    simStop.disabled = false;
    overview();
    function step() {
      const { value: sample, done } = samples.next();
      if (done) { stopSimulation('Simulation beendet.'); return; }
      const point = [sample.lat, sample.lon];
      if (!simulatedPosition) simulatedPosition = L.circleMarker(point, {
        radius: 8, color: '#633f9d', fillColor: '#bc96ff', fillOpacity: 1,
      }).addTo(map).bindTooltip('Simulation', { permanent: true });
      simulatedPosition.setLatLng(point);
      simStatus.textContent = 'Simulation · ' + sample.label;
      const event = tour.sample(sample, visits);
      if (event) {
        const row = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Hinweis: ' + event.name;
        button.onclick = () => openPlace(event);
        row.append(button);
        events.append(row);
      }
    }
    step();
    simulationTimer = setInterval(step, 900);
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
      status.textContent = failed === 3 ? 'Wikipedia nicht erreichbar. Die eingebauten Orte bleiben verfügbar.' :
        hits.length + ' Treffer zur Prüfung.' + (failed ? ' Die Suche war teilweise erreichbar.' : '');
      for (const hit of hits) {
        const row = document.createElement('li');
        const link = document.createElement('a');
        link.href = 'https://de.wikipedia.org/?curid=' + hit.pageid;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = hit.title;
        const district = districtAt(boundaries, hit.lat, hit.lon);
        row.append(link, ' · ' + district.bez + ' · ' + hit.lat.toFixed(5) + ', ' + hit.lon.toFixed(5));
        list.append(row);
      }
    } catch { status.textContent = 'Wikipedia-Suche fehlgeschlagen. Die eingebauten Orte bleiben verfügbar.'; }
    finally { button.disabled = false; }
  };
}

initialize().catch(error => {
  console.error(error);
  element('map-status').textContent = 'Die lokalen Kartendaten konnten nicht geladen werden.';
});
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
