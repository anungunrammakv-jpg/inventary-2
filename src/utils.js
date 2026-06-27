// Единая точка расчёта "ожидаемого количества"
export const getExpectedQty = (item) => item.imeis?.length > 0 ? item.imeis.length : (parseFloat(item.expectedQty) || 0);

// Звук/вибро-фидбек при сканировании (работает офлайн на ТСД)
const playBeep = (frequency, duration) => {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain); gain.connect(ctx.destination);
    osc.frequency.value = frequency;
    gain.gain.setValueAtTime(0.3, ctx.currentTime);
    osc.start();
    osc.stop(ctx.currentTime + duration);
  } catch { /* звук не критичен — молча игнорируем, если AudioContext недоступен */ }
};

export const playSuccessBeep = () => playBeep(1200, 0.1);
export const playErrorBeep = () => { playBeep(300, 0.15); if (navigator.vibrate) navigator.vibrate(150); };

// Ключи localStorage — чтобы не потерять сессию при перезагрузке
export const STORAGE_KEYS = {
  inventoryData: 'tsd_inventoryData',
  scannedItems: 'tsd_scannedItems',
  scanHistory: 'tsd_scanHistory',
};

export const loadFromStorage = (key, fallback) => {
  try {
    const saved = localStorage.getItem(key);
    return saved ? JSON.parse(saved) : fallback;
  } catch { return fallback; }
};

export const saveToStorage = (key, value) => {
  try { localStorage.setItem(key, JSON.stringify(value));
  } catch { /* квота/приватный режим — не критично */ }
};
