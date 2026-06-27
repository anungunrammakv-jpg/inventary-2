import { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { getExpectedQty, playSuccessBeep, playErrorBeep, STORAGE_KEYS, loadFromStorage, saveToStorage } from './utils';

export default function useInventoryLogic() {
  const [currentScreen, setCurrentScreen] = useState('START');
  const [activeListTab, setActiveListTab] = useState('MAIN');
  const [inventoryData, setInventoryData] = useState(() => loadFromStorage(STORAGE_KEYS.inventoryData, []));
  const [scannedItems, setScannedItems] = useState(() => loadFromStorage(STORAGE_KEYS.scannedItems, {}));
  const [scanHistory, setScanHistory] = useState(() => loadFromStorage(STORAGE_KEYS.scanHistory, []));
  const [searchQuery, setSearchQuery] = useState('');
  const [scanModeWarehouse, setScanModeWarehouse] = useState(false);
  const [scanModeBox, setScanModeBox] = useState(false);
  const [toastMessage, setToastMessage] = useState(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [buildError, setBuildError] = useState(null);
  const [selectedDeltas, setSelectedDeltas] = useState([]);
  const [isFilterOpen, setIsFilterOpen] = useState(false);

  const scannerInputRef = useRef(null);
  const [scannerInputValue, setScannerInputValue] = useState('');

  const showToast = useCallback((message) => {
    setToastMessage(message);
    setTimeout(() => setToastMessage(null), 3000);
  }, []);

  const normalizeItemState = useCallback((state = {}) => {
    const imeis = state.imeis || {};
    return {
      actualQty: Math.max(Number(state.actualQty) || 0, Object.keys(imeis).length),
      imeis,
    };
  }, []);

  const addHistoryRecord = useCallback((record) => {
    setScanHistory((prev) => [{
      scanId: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      time: new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      ...record,
    }, ...prev].slice(0, 500));
  }, []);

  useEffect(() => { saveToStorage(STORAGE_KEYS.inventoryData, inventoryData); }, [inventoryData]);
  useEffect(() => { saveToStorage(STORAGE_KEYS.scannedItems, scannedItems); }, [scannedItems]);
  useEffect(() => { saveToStorage(STORAGE_KEYS.scanHistory, scanHistory); }, [scanHistory]);

  const readTextWithEncoding = (file, encoding) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (event) => resolve(event.target.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file, encoding);
  });

  const readFileText = async (file) => {
    let text = await readTextWithEncoding(file, 'utf-8');
    const probe = text.toLowerCase();
    if (!probe.includes('код тдб') && !probe.includes('товар')) {
      text = await readTextWithEncoding(file, 'windows-1251');
    }

    let cleanedText = '';
    let inQuotes = false;
    for (let i = 0; i < text.length; i += 1) {
      if (text[i] === '"') inQuotes = !inQuotes;
      cleanedText += inQuotes && (text[i] === '\n' || text[i] === '\r') ? ' ' : text[i];
    }
    return cleanedText.split('\n').map((line) => line.replace(/\r$/, ''));
  };

  const findHeaders = (lines) => {
    for (let i = 0; i < Math.min(lines.length, 30); i += 1) {
      const delimiter = lines[i].includes('\t') ? '\t' : ';';
      const cols = lines[i].split(delimiter).map((col) => col.trim().toLowerCase());
      const idIndex = cols.findIndex((col) => col.includes('код тдб'));
      if (idIndex !== -1) {
        let qtyIndex = cols.findIndex((col) => col.includes('залишок') || col.includes('остаток') || col.includes('магазин'));
        if (qtyIndex === -1 && i + 1 < lines.length) {
          const nextCols = lines[i + 1].split(delimiter).map((col) => col.trim().toLowerCase());
          qtyIndex = nextCols.findIndex((col) => col.includes('залишок') || col.includes('остаток'));
        }
        return {
          headerLineIndex: i,
          delimiter,
          idIndex,
          nameIndex: cols.findIndex((col) => col === 'товар' || col.includes('номенклатура')),
          qtyIndex,
          barcodeIndex: cols.findIndex((col) => col.includes('штрихкод') || col.includes('штрих-код') || col.includes('barcode')),
        };
      }
    }
    return null;
  };

  const parseQty = (value) => parseFloat(String(value || '0').replace(/\s/g, '').replace(/'/g, '').replace(',', '.')) || 0;

  const handleStartProcessing = async (files) => {
    setIsProcessing(true);
    setBuildError(null);
    try {
      const inventoryMap = new Map();
      const blacklist = [
        'apple', 'iphone', 'ipad', 'macbook', 'airpods', 'watch', 'samsung', 'xiaomi', 'redmi',
        'смартфон', 'телефон', 'наушники', 'навушники', 'чохол', 'чехол', 'скло', 'стекло',
        'кабель', 'адаптер', 'б/в', 'б/у', 'колір', 'цвет', 'gb', 'tb', 'гб', 'тб',
      ];

      for (const imeiFile of files.imei) {
        const imeiLines = await readFileText(imeiFile);
        const imeiHeaders = findHeaders(imeiLines);
        if (!imeiHeaders) continue;
        let lastProductId = null;
        for (let i = imeiHeaders.headerLineIndex + 1; i < imeiLines.length; i += 1) {
          const cols = imeiLines[i].split(imeiHeaders.delimiter).map((col) => col.trim());
          if (cols.length > imeiHeaders.idIndex && cols[imeiHeaders.idIndex]) {
            lastProductId = cols[imeiHeaders.idIndex];
            if (!inventoryMap.has(lastProductId)) {
              inventoryMap.set(lastProductId, {
                id: lastProductId,
                name: cols[imeiHeaders.nameIndex] || 'Неизвестный товар',
                expectedQty: parseQty(cols[imeiHeaders.qtyIndex]),
                imeis: [],
                barcodes: [],
                type: 'IMEI',
              });
            }
          } else if (lastProductId && cols[0]) {
            const potentialImei = cols[0].trim();
            const hasCyrillic = /[а-яёіїєґА-ЯЁІЇЄҐ]/.test(potentialImei);
            const isFormatValid = /^[A-Za-z0-9\-/]{6,30}$/.test(potentialImei);
            const hasDigit = /\d/.test(potentialImei);
            const hasNoBlacklist = !blacklist.some((word) => potentialImei.toLowerCase().includes(word));
            const isPureDigits = /^\d+$/.test(potentialImei);
            const isValidLength = isPureDigits ? potentialImei.length >= 8 : potentialImei.length >= 6 && potentialImei.length <= 20;

            let isOtherColsEmpty = true;
            for (let j = 1; j < cols.length; j += 1) {
              if (cols[j] && cols[j].length > 4 && cols[j].toLowerCase().includes('грн')) {
                isOtherColsEmpty = false;
                break;
              }
            }

            if (isFormatValid && hasDigit && hasNoBlacklist && !hasCyrillic && isValidLength && isOtherColsEmpty) {
              const product = inventoryMap.get(lastProductId);
              if (product && !product.imeis.includes(potentialImei)) product.imeis.push(potentialImei);
            }
          }
        }
      }

      if (files.main) {
        const mainLines = await readFileText(files.main);
        const mainHeaders = findHeaders(mainLines);
        if (mainHeaders) {
          for (let i = mainHeaders.headerLineIndex + 1; i < mainLines.length; i += 1) {
            const cols = mainLines[i].split(mainHeaders.delimiter).map((col) => col.trim());
            if (cols.length > mainHeaders.idIndex && cols[mainHeaders.idIndex]) {
              const id = cols[mainHeaders.idIndex];
              if (inventoryMap.has(id)) continue;
              inventoryMap.set(id, {
                id,
                name: cols[mainHeaders.nameIndex] || 'Неизвестный товар',
                expectedQty: parseQty(cols[mainHeaders.qtyIndex]),
                imeis: [],
                barcodes: [],
                type: 'MAIN',
              });
            }
          }
        }
      }

      if (files.barcode) {
        const bcLines = await readFileText(files.barcode);
        const bcHeaders = findHeaders(bcLines);
        if (bcHeaders && bcHeaders.barcodeIndex !== -1) {
          for (let i = bcHeaders.headerLineIndex + 1; i < bcLines.length; i += 1) {
            const cols = bcLines[i].split(bcHeaders.delimiter).map((col) => col.trim());
            const id = cols[bcHeaders.idIndex];
            const barcode = cols[bcHeaders.barcodeIndex];
            if (id && barcode && barcode.length > 3) {
              let product = inventoryMap.get(id);
              if (!product) {
                product = {
                  id,
                  name: cols[bcHeaders.nameIndex] || 'Неизвестный товар',
                  expectedQty: parseQty(cols[bcHeaders.qtyIndex]),
                  imeis: [],
                  barcodes: [],
                  type: 'MAIN',
                };
                inventoryMap.set(id, product);
              }
              const cleanBarcode = barcode.replace(/['"=\s]/g, '');
              if (!product.barcodes.includes(cleanBarcode) && cleanBarcode.length > 3) product.barcodes.push(cleanBarcode);
            }
          }
        }
      }

      const finalArray = Array.from(inventoryMap.values());
      if (finalArray.length === 0) throw new Error('Не удалось извлечь товары из файлов.');

      setInventoryData(finalArray);
      setScannedItems({});
      setScanHistory([]);
      setSelectedDeltas([]);
      setActiveListTab(finalArray.some((item) => item.type === 'MAIN') ? 'MAIN' : 'IMEI');
      setCurrentScreen('WORK');
    } catch (err) {
      setBuildError(`Ошибка сборки: ${err.message}`);
    } finally {
      setIsProcessing(false);
    }
  };

  const resolveQtyInput = useCallback((itemId, value) => {
    const text = String(value ?? '').trim();
    const current = scannedItems[itemId]?.actualQty || 0;
    if (text.startsWith('+')) return current + (parseFloat(text.slice(1)) || 0);
    if (text.startsWith('-')) return Math.max(0, current - (parseFloat(text.slice(1)) || 0));
    return parseFloat(text) || 0;
  }, [scannedItems]);

  const handleUpdateQty = (id, inputString, imei = null, applyToBase = true, applyToImei = true) => {
    const cleanInput = inputString.trim();
    if (cleanInput !== '') {
      const probe = cleanInput.startsWith('+') || cleanInput.startsWith('-') ? cleanInput.substring(1) : cleanInput;
      if (probe === '' || Number.isNaN(parseFloat(probe))) {
        showToast(`Некорректный ввод: "${inputString}"`);
        return;
      }
    }

    setScannedItems((prev) => {
      const current = prev[id] || { actualQty: 0, imeis: {} };
      const next = { actualQty: current.actualQty || 0, imeis: { ...(current.imeis || {}) } };
      if (!imei && applyToBase) {
        next.actualQty = resolveQtyInput(id, cleanInput);
      } else if (imei && applyToImei) {
        const qty = parseFloat(cleanInput) || 0;
        if (qty <= 0) delete next.imeis[imei];
        else next.imeis[imei] = 1;
      }
      return { ...prev, [id]: normalizeItemState(next) };
    });

    addHistoryRecord({
      itemId: id,
      itemName: inventoryData.find((item) => item.id === id)?.name || null,
      scannedCode: imei || cleanInput,
      status: 'MANUAL',
    });
  };

  const findItemByCode = useCallback((code) => {
    const lowerCode = String(code).trim().toLowerCase();
    for (const item of inventoryData) {
      if (item.id.toLowerCase() === lowerCode) return { item, matchedImei: null };
      if ((item.barcodes || []).some((barcode) => String(barcode).toLowerCase() === lowerCode)) return { item, matchedImei: null };
      const matchedImei = (item.imeis || []).find((imei) => String(imei).toLowerCase() === lowerCode);
      if (matchedImei) return { item, matchedImei };
    }
    return null;
  }, [inventoryData]);

  const handleScannerSubmit = (scannedValue) => {
    const found = findItemByCode(scannedValue);
    if (!found) {
      addHistoryRecord({ itemId: null, itemName: null, scannedCode: scannedValue, status: 'NOT_FOUND' });
      showToast(`Код не найден: ${scannedValue}`);
      playErrorBeep();
      return;
    }

    const { item, matchedImei } = found;
    setScannedItems((prev) => {
      const current = prev[item.id] || { actualQty: 0, imeis: {} };
      const next = { actualQty: current.actualQty || 0, imeis: { ...(current.imeis || {}) } };

      if (matchedImei) {
        const updateBaseQty = Boolean(scanModeWarehouse || scanModeBox);
        const updateImeiState = Boolean(scanModeWarehouse || !scanModeBox);
        if (updateImeiState) next.imeis[matchedImei] = 1;
        if (updateBaseQty) next.actualQty += 1;
      } else {
        next.actualQty += 1;
      }

      return { ...prev, [item.id]: normalizeItemState(next) };
    });

    addHistoryRecord({ itemId: item.id, itemName: item.name, scannedCode: scannedValue, status: 'OK' });
    playSuccessBeep();
  };

  const handleScannerKeyDown = (e) => {
    if (e.key === 'Enter' && scannerInputValue.trim() !== '') {
      const value = scannerInputValue.trim();
      setScannerInputValue('');
      handleScannerSubmit(value);
      setTimeout(() => scannerInputRef.current?.focus(), 10);
    }
  };

  const toggleWarehouse = () => {
    setScanModeWarehouse((enabled) => !enabled);
    showToast(`Режим "Склад" ${!scanModeWarehouse ? 'включен' : 'выключен'}`);
  };

  const toggleBox = () => {
    setScanModeBox((enabled) => !enabled);
    showToast(`Режим "Коробка" ${!scanModeBox ? 'включен' : 'выключен'}`);
  };

  const handleTabChange = (tab) => {
    if (activeListTab !== tab) {
      setSelectedDeltas([]);
      setSearchQuery('');
      setActiveListTab(tab);
    }
    setCurrentScreen('WORK');
  };

  const currentTabData = useMemo(() => inventoryData.filter((item) => item.type === activeListTab), [inventoryData, activeListTab]);
  const getDeltaKey = (expected, actual) => {
    const currentActual = actual !== undefined && actual !== '' ? parseFloat(actual) : 0;
    const diff = Number((currentActual - expected).toFixed(3));
    return diff > 0 ? `+${diff}` : `${diff}`;
  };

  const deltaStats = useMemo(() => {
    const stats = {};
    currentTabData.forEach((item) => {
      const expectedQty = getExpectedQty(item);
      const actualQty = scannedItems[item.id]?.actualQty;
      const deltaKey = getDeltaKey(expectedQty, actualQty);
      stats[deltaKey] = (stats[deltaKey] || 0) + 1;
    });
    return stats;
  }, [currentTabData, scannedItems]);

  const sortedDeltaKeys = useMemo(() => Object.keys(deltaStats).sort((a, b) => parseFloat(a) - parseFloat(b)), [deltaStats]);

  const filteredData = useMemo(() => {
    let result = currentTabData;
    if (searchQuery) {
      const lowerQuery = searchQuery.toLowerCase().trim();
      result = result.filter((item) => (
        item.id.toLowerCase().includes(lowerQuery)
        || item.name.toLowerCase().includes(lowerQuery)
        || (item.imeis && item.imeis.some((imei) => imei.toLowerCase().includes(lowerQuery)))
        || (item.barcodes && item.barcodes.some((bc) => bc.toLowerCase().includes(lowerQuery)))
      ));
    }
    if (selectedDeltas.length > 0) {
      result = result.filter((item) => {
        const expectedQty = getExpectedQty(item);
        const actualQty = scannedItems[item.id]?.actualQty;
        return selectedDeltas.includes(getDeltaKey(expectedQty, actualQty));
      });
    }
    return result;
  }, [currentTabData, searchQuery, scannedItems, selectedDeltas]);

  const activeDataForProgress = currentScreen === 'SCAN' ? inventoryData : currentTabData;
  const progressScanned = activeDataForProgress.filter((item) => scannedItems[item.id]?.actualQty !== undefined).length;
  const progressTotal = activeDataForProgress.length;

  return {
    currentScreen, setCurrentScreen, activeListTab,
    inventoryData, scannedItems, scanHistory,
    searchQuery, setSearchQuery,
    scanModeWarehouse, scanModeBox, toggleWarehouse, toggleBox,
    toastMessage,
    isProcessing, buildError, handleStartProcessing,
    selectedDeltas, setSelectedDeltas, isFilterOpen, setIsFilterOpen,
    scannerInputRef, scannerInputValue, setScannerInputValue, handleScannerKeyDown,
    handleUpdateQty, handleTabChange,
    currentTabData, deltaStats, sortedDeltaKeys, filteredData,
    progressScanned, progressTotal,
  };
}
