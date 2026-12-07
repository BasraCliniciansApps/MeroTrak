// In-app alerts for the laboratory: sound, vibration and a tab-title counter while the app is open.
// (Background push needs a server; this works only while MeroTrak is open or recently in the background.)
const KEY = 'merotrak_alerts';
const BASE_TITLE = document.title;
let actx = null;

export const alertsEnabled = () => localStorage.getItem(KEY) !== '0';
export const setAlertsEnabled = (on) => { try { localStorage.setItem(KEY, on ? '1' : '0'); } catch (e) {} if (on) unlockAudio(); };

// Browsers only allow sound after a user gesture, so the first tap anywhere unlocks it.
export function unlockAudio() {
  try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume(); } catch (e) {}
}
window.addEventListener('pointerdown', unlockAudio, { once: true, passive: true });

function beep() {
  if (!actx) return;
  try {
    const t = actx.currentTime;
    [880, 1175].forEach((f, i) => {
      const o = actx.createOscillator(), g = actx.createGain(); o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + i * 0.18); g.gain.exponentialRampToValueAtTime(0.25, t + i * 0.18 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.18 + 0.16);
      o.connect(g); g.connect(actx.destination); o.start(t + i * 0.18); o.stop(t + i * 0.18 + 0.18);
    });
  } catch (e) {}
}

export function notifyNew() {
  if (!alertsEnabled()) return;
  beep(); try { if (navigator.vibrate) navigator.vibrate([160, 80, 160]); } catch (e) {}
}

export function setTitleCount(n) { document.title = n > 0 ? `(${n}) ${BASE_TITLE}` : BASE_TITLE; }
