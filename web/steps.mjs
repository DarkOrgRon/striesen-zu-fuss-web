export const stepTargets = [3000, 6000, 10000];
const stepKey = 'striesen-zu-fuss:steps:v1';
const number = new Intl.NumberFormat('de-DE');

function localDay(now) {
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].join('-');
}

export function readSteps(storage, now = new Date()) {
  const day = localDay(now);
  try {
    const value = JSON.parse(storage.getItem(stepKey));
    if (value?.day === day && Number.isSafeInteger(value.total) && value.total >= 0) return value.total;
  } catch {
    // Storage can be disabled or cleared.
  }
  return null;
}

function recordSteps(storage, total, now = new Date()) {
  storage.setItem(stepKey, JSON.stringify({ day: localDay(now), total }));
}

export function stepDetector() {
  let baseline;
  let previousTime = -Infinity;
  let lastPeak = -Infinity;
  let pulses = 0;
  let armed = true;
  return (time, magnitude) => {
    if (!Number.isFinite(magnitude) || !Number.isFinite(time) || time <= previousTime) return 0;
    if (time - previousTime > 1100) {
      baseline = magnitude;
      pulses = 0;
      armed = true;
    }
    previousTime = time;
    baseline += (magnitude - baseline) * 0.075;
    const wave = magnitude - baseline;
    if (wave < 0.35) armed = true;
    if (wave < 1.15 || !armed || time - lastPeak < 300) return 0;
    armed = false;
    pulses = time - lastPeak > 1100 ? 1 : pulses + 1;
    lastPeak = time;
    if (pulses < 3) return 0;
    return pulses === 3 ? 3 : 1;
  };
}

export function mountSteps(element) {
  const count = element('step-count');
  const progress = element('step-progress');
  const next = element('next-goal');
  const status = element('step-status');
  const button = element('motion-permission');
  let day = localDay(new Date());
  let total = null;
  let detector;
  let timeout;
  let live = false;
  let sensorSeen = false;
  let hasStorage = true;
  let requesting = false;

  function syncDay() {
    const today = localDay(new Date());
    if (today !== day) {
      day = today;
      total = null;
      if (live) detector = stepDetector();
    }
    if (!hasStorage) return;
    try { total = readSteps(localStorage) ?? total; }
    catch { hasStorage = false; }
  }

  function render() {
    syncDay();
    count.textContent = total === null ? '–' : number.format(total);
    progress.value = total ?? 0;
    const nextTarget = stepTargets.find(target => (total ?? 0) < target);
    next.textContent = !nextTarget ? 'Tagesziel erreicht.' : total === null
      ? 'Erstes Abzeichen bei 3.000 Schritten.'
      : 'Noch ' + number.format(nextTarget - total) + ' bis zum nächsten Abzeichen.';
    for (const badge of document.querySelectorAll('[data-steps]')) {
      const threshold = Number(badge.dataset.steps);
      const reached = total !== null && total >= threshold;
      badge.classList.toggle('earned', reached);
      badge.textContent = (reached ? '✓ ' : '') + number.format(threshold);
      badge.setAttribute('aria-label', number.format(threshold) + ' Schritte' + (reached ? ', erreicht' : ''));
    }
  }

  function measure(event) {
    if (document.hidden) return;
    const sensor = [event.accelerationIncludingGravity, event.acceleration]
      .find(value => value && [value.x, value.y, value.z].every(Number.isFinite));
    if (!sensor) return;
    syncDay();
    const increment = detector(event.timeStamp, Math.hypot(sensor.x, sensor.y, sensor.z));
    if (sensorSeen && increment === 0 && total !== null) return;
    sensorSeen = true;
    clearTimeout(timeout);
    total = (total ?? 0) + increment;
    if (hasStorage) {
      try { recordSteps(localStorage, total); }
      catch { hasStorage = false; }
    }
    status.textContent = hasStorage ? 'Browserzählung läuft bei eingeschaltetem Display.'
      : 'Browserzählung läuft. Der Browser speichert den Tageswert nicht.';
    render();
  }

  function stop(message) {
    clearTimeout(timeout);
    window.removeEventListener('devicemotion', measure);
    live = false;
    if (message) status.textContent = message;
  }

  function waitForSensor() {
    clearTimeout(timeout);
    timeout = setTimeout(() => {
      if (!document.hidden && !sensorSeen) stop('Schritte nicht verfügbar. Der Browser liefert keine Bewegungsdaten.');
    }, 3500);
  }

  async function enableMotion(fromPermissionButton = false) {
    if (document.hidden || live || requesting) return;
    const motion = window.DeviceMotionEvent;
    if (!motion || !window.isSecureContext) {
      stop('Schritte nicht verfügbar. Dieser Browser bietet keine Bewegungserfassung.');
      return;
    }
    requesting = true;
    button.disabled = true;
    try {
      if (typeof motion.requestPermission === 'function' && await motion.requestPermission() !== 'granted') {
        button.hidden = !fromPermissionButton;
        stop('Schritte nicht verfügbar. Bewegungszugriff abgelehnt.');
        return;
      }
      detector = stepDetector();
      sensorSeen = false;
      live = true;
      button.hidden = true;
      status.textContent = 'Bewegungssensor wird gestartet …';
      window.addEventListener('devicemotion', measure);
      waitForSensor();
    } catch {
      button.hidden = false;
      stop(fromPermissionButton ? 'Schritte nicht verfügbar. Bewegungszugriff fehlgeschlagen.'
        : 'Erlaube den Bewegungszugriff einmalig, damit die Zählung automatisch startet.');
    } finally {
      requesting = false;
      button.disabled = false;
    }
  }

  button.onclick = () => enableMotion(true);

  document.addEventListener('visibilitychange', () => {
    render();
    if (!live) { if (!document.hidden) enableMotion(); return; }
    clearTimeout(timeout);
    detector = stepDetector();
    sensorSeen = false;
    if (document.hidden) status.textContent = 'Browserzählung pausiert im Hintergrund.';
    else waitForSensor();
  });
  window.addEventListener('pageshow', () => { render(); enableMotion(); });
  window.addEventListener('pagehide', () => stop('Browserzählung pausiert.'));
  window.addEventListener('storage', render);
  setInterval(render, 30000);
  render();
  enableMotion();
}
