#!/usr/bin/env node
/**
 * İnşaatCAD Pro — Otomatik Günlük İnşaat Malzemesi Fiyat Güncelleyici
 * Ücretsiz açık kur API'lerinden (open.er-api.com, frankfurter.app, jsdelivr currency-api)
 * güncel USD/TL ve EUR/TL kurlarını çeker; mevcut fiyatlar.json içindeki referans kurlara
 * oranla tüm malzeme, donatı ve gösterge birim fiyatlarını günceller.
 *
 * Harici API'ye ulaşılamazsa mevcut fiyatlar.json dosyasını kesinlikle bozmaz ve
 * hata fırlatmadan (exit 0) sonlanır.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const PRICES_FILE = path.resolve(__dirname, "..", "fiyatlar.json");
const REQUEST_TIMEOUT_MS = 10000;

// Her malzeme ve donatı kaleminin döviz/maliyet bileşim sınıfı
const ITEM_DRIVERS = {
  // Prefabrik (25 kalem)
  celik_9cm: "steel",
  celik_14cm: "steel",
  celik_c_sasi: "steel",
  celik_npi_sasi: "steel",
  betopan_18mm: "panel",
  osb_cift_kat: "panel",
  celik_merdiven_std: "steel",
  celik_merdiven_luks: "steel",
  boardex: "panel",
  osb_dis: "panel",
  dekoratif_kaplama: "panel",
  alcipan_ic: "finish",
  osb_ic: "panel",
  alci_kaplama: "finish",
  tas_yunu: "panel",
  cam_yunu: "panel",
  sandvic_panel: "panel",
  kenet_cati: "steel",
  sac_cati: "steel",
  shingle_pref: "panel",
  kumlu_membran: "panel",
  osb_altlik: "panel",
  laminant_pref: "finish",
  fayans_kalebodur: "finish",
  sap_pref: "cement",

  // Yığma (27 kalem)
  harman_tugla: "masonry",
  bims_blok: "masonry",
  gazbeton_yigma: "masonry",
  dogal_tas: "masonry",
  hatil_tbdy_std: "cement",
  hatil_tbdy_plus: "cement",
  yigma_plak_doseme: "cement",
  yigma_asmolen_doseme: "cement",
  yigma_surekli_temel: "cement",
  yigma_radye_temel: "cement",
  yigma_beton_merdiven: "cement",
  yigma_celik_merdiven: "steel",
  mantolama_eps: "panel",
  kaba_ince_siva: "cement",
  mineral_siva: "finish",
  dis_boya_yigma: "finish",
  alci_siva_yigma: "finish",
  kaba_siva_ic: "cement",
  saten_alci_yigma: "finish",
  su_bazli_boya: "finish",
  ahsap_kiremit: "masonry",
  shingle_yigma: "panel",
  osb_membran_yigma: "panel",
  seramik_yigma: "finish",
  laminant_yigma: "finish",
  sap_yigma: "cement",
  cimento_kum: "cement",

  // Betonarme (23 kalem)
  beton_c30_demir: "steel",
  beton_c25_demir: "steel",
  beton_c35_demir: "steel",
  radye_45cm: "steel",
  mutemadi_2kat: "steel",
  tabliye_plak_15: "cement",
  tabliye_asmolen: "cement",
  betonarme_merdiven_mermer: "cement",
  betonarme_merdiven_seramik: "cement",
  delikli_tugla: "masonry",
  gazbeton_ytong: "masonry",
  bims_betonarme: "masonry",
  mantolama_tasyunu: "panel",
  kaba_siva_dekoratif: "finish",
  makine_alci_asma_tavan: "finish",
  makine_alci_standart: "finish",
  karkas_kiremit: "masonry",
  sandvic_beton: "panel",
  teras_izolasyon: "panel",
  granit_laminant_karma: "finish",
  laminant_agirlikli: "finish",
  likit_membran_xps: "panel",
  likit_membran_sade: "panel",

  // Donatılar (10 kalem)
  door_dis: "steel",
  door_ic: "finish",
  door_banyo: "finish",
  window: "panel",
  klozet: "finish",
  alaturka: "finish",
  lavabo: "finish",
  mutfak: "finish",
  veranda: "panel",
  sound_insulation: "panel"
};

function getTurkeyIsoTimestamp(date = new Date()) {
  // Türkiye UTC+03:00 (sabit)
  const trMs = date.getTime() + 3 * 60 * 60 * 1000;
  const d = new Date(trMs);
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+03:00`
  );
}

async function fetchJsonWithTimeout(url, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": "InsaatCAD-Pro-PriceUpdater/2.0"
      },
      signal: controller.signal
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} (${url})`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function isValidRate(v) {
  return typeof v === "number" && Number.isFinite(v) && v > 5 && v < 500;
}

// Ücretsiz açık kur API'lerinden USD/TL ve EUR/TL çeker (yedekli)
async function fetchLiveExchangeRates() {
  if (process.env.FORCE_OFFLINE_TEST === "1") {
    throw new Error("FORCE_OFFLINE_TEST aktif");
  }

  // 1. Birincil kaynak: open.er-api.com (USD ve EUR ayrı ayrı)
  try {
    const [usdData, eurData] = await Promise.all([
      fetchJsonWithTimeout("https://open.er-api.com/v6/latest/USD"),
      fetchJsonWithTimeout("https://open.er-api.com/v6/latest/EUR").catch(() => null)
    ]);

    const usdTry = Number(usdData && usdData.rates && usdData.rates.TRY);
    let eurTry = Number(eurData && eurData.rates && eurData.rates.TRY);

    // EUR uç noktası yanıt vermediyse USD çapraz kurundan türet
    if (!isValidRate(eurTry) && usdData && usdData.rates && usdData.rates.EUR) {
      eurTry = usdTry / Number(usdData.rates.EUR);
    }

    if (isValidRate(usdTry) && isValidRate(eurTry)) {
      return {
        usdTry: Number(usdTry.toFixed(4)),
        eurTry: Number(eurTry.toFixed(4)),
        source: "open.er-api.com"
      };
    }
  } catch (err) {
    console.warn("[WARN] open.er-api.com başarısız:", err.message);
  }

  // 2. İkincil yedek kaynak: api.frankfurter.app (ECB verisi)
  try {
    const [usdData, eurData] = await Promise.all([
      fetchJsonWithTimeout("https://api.frankfurter.app/latest?from=USD&to=TRY,EUR"),
      fetchJsonWithTimeout("https://api.frankfurter.app/latest?from=EUR&to=TRY").catch(() => null)
    ]);

    const usdTry = Number(usdData && usdData.rates && usdData.rates.TRY);
    let eurTry = Number(eurData && eurData.rates && eurData.rates.TRY);

    if (!isValidRate(eurTry) && usdData && usdData.rates && usdData.rates.EUR) {
      eurTry = usdTry / Number(usdData.rates.EUR);
    }

    if (isValidRate(usdTry) && isValidRate(eurTry)) {
      return {
        usdTry: Number(usdTry.toFixed(4)),
        eurTry: Number(eurTry.toFixed(4)),
        source: "api.frankfurter.app"
      };
    }
  } catch (err) {
    console.warn("[WARN] api.frankfurter.app başarısız:", err.message);
  }

  // 3. Üçüncül yedek kaynak: jsDelivr Currency CDN API
  try {
    const [usdData, eurData] = await Promise.all([
      fetchJsonWithTimeout("https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json"),
      fetchJsonWithTimeout("https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/eur.json").catch(() => null)
    ]);

    const usdTry = Number(usdData && usdData.usd && usdData.usd.try);
    let eurTry = Number(eurData && eurData.eur && eurData.eur.try);

    if (!isValidRate(eurTry) && usdData && usdData.usd && usdData.usd.eur) {
      eurTry = usdTry / Number(usdData.usd.eur);
    }

    if (isValidRate(usdTry) && isValidRate(eurTry)) {
      return {
        usdTry: Number(usdTry.toFixed(4)),
        eurTry: Number(eurTry.toFixed(4)),
        source: "cdn.jsdelivr.net/currency-api"
      };
    }
  } catch (err) {
    console.warn("[WARN] jsDelivr currency-api başarısız:", err.message);
  }

  throw new Error("Tüm harici kur API kaynakları yanıt vermedi.");
}

function roundPrice(value, currentPrice) {
  if (!Number.isFinite(value) || value <= 0) return currentPrice;
  if (currentPrice >= 20000) return Math.max(100, Math.round(value / 100) * 100);
  if (currentPrice >= 2000) return Math.max(10, Math.round(value / 10) * 10);
  if (currentPrice >= 100) return Math.max(5, Math.round(value / 5) * 5);
  return Math.max(0.5, Number(value.toFixed(2)));
}

function computeDriverMultipliers(prevUsd, prevEur, nextUsd, nextEur) {
  // Güvenlik sınırı: tek seferde aşırı bozuk veri gelirse koruma uygula
  const rawDUsd = (nextUsd - prevUsd) / prevUsd;
  const rawDEur = (nextEur - prevEur) / prevEur;
  const clampDelta = (d) => Math.max(-0.35, Math.min(0.85, d));

  const dUsd = clampDelta(rawDUsd);
  const dEur = clampDelta(rawDEur);

  return {
    steel: 1 + (0.75 * dUsd + 0.20 * dEur),   // Demir & Çelik (USD ağırlıklı)
    panel: 1 + (0.60 * dEur + 0.25 * dUsd),   // Panel, Yalıtım, PVC (EUR ağırlıklı)
    cement: 1 + (0.45 * dUsd + 0.20 * dEur),  // Hazır Beton, Çimento, Hatıl
    masonry: 1 + (0.35 * dUsd + 0.20 * dEur), // Tuğla, Bims, Gazbeton, Kiremit
    finish: 1 + (0.40 * dEur + 0.20 * dUsd)   // Sıva, Alçıpan, Boya, Parke, İşçilik
  };
}

async function main() {
  if (!fs.existsSync(PRICES_FILE)) {
    console.error("[ERROR] fiyatlar.json bulunamadı:", PRICES_FILE);
    process.exit(1);
  }

  let currentData;
  try {
    currentData = JSON.parse(fs.readFileSync(PRICES_FILE, "utf8"));
  } catch (err) {
    console.error("[ERROR] Mevcut fiyatlar.json geçersiz JSON:", err.message);
    process.exit(1);
  }

  const prevUsd = Number(currentData.gostergeler && currentData.gostergeler.usd_tl);
  const prevEur = Number(currentData.gostergeler && currentData.gostergeler.eur_tl);

  if (!isValidRate(prevUsd) || !isValidRate(prevEur)) {
    console.error("[ERROR] fiyatlar.json içindeki referans kurlar geçersiz.");
    process.exit(1);
  }

  let liveRates;
  try {
    liveRates = await fetchLiveExchangeRates();
  } catch (err) {
    console.warn("[WARN]", err.message);
    console.warn("[WARN] Mevcut fiyatlar.json değerleri korundu, dosya değiştirilmedi.");
    process.exit(0);
  }

  console.log(
    `[INFO] Canlı kurlar çekildi (${liveRates.source}): USD/TL=${liveRates.usdTry} (önceki: ${prevUsd}), EUR/TL=${liveRates.eurTry} (önceki: ${prevEur})`
  );

  const multipliers = computeDriverMultipliers(prevUsd, prevEur, liveRates.usdTry, liveRates.eurTry);

  // Klon oluştur (orijinal veriyi bozmadan işle)
  const updatedData = JSON.parse(JSON.stringify(currentData));
  updatedData.lastUpdated = getTurkeyIsoTimestamp(new Date());

  // 1) Göstergeleri güncelle
  const g = updatedData.gostergeler || {};
  g.demir_ton = roundPrice(Number(g.demir_ton) * multipliers.steel, Number(g.demir_ton));
  g.beton_c30_m3 = roundPrice(Number(g.beton_c30_m3) * multipliers.cement, Number(g.beton_c30_m3));
  g.cimento_torba_50kg = roundPrice(Number(g.cimento_torba_50kg) * multipliers.cement, Number(g.cimento_torba_50kg));
  g.tugla_adet = roundPrice(Number(g.tugla_adet) * multipliers.masonry, Number(g.tugla_adet));
  g.usd_tl = Number(liveRates.usdTry.toFixed(2));
  g.eur_tl = Number(liveRates.eurTry.toFixed(2));
  updatedData.gostergeler = g;

  // 2) Malzemeleri güncelle (prefabrik, yigma, betonarme — 75 kalem)
  let updatedItemCount = 0;
  if (updatedData.malzemeler && typeof updatedData.malzemeler === "object") {
    for (const bType of Object.keys(updatedData.malzemeler)) {
      const group = updatedData.malzemeler[bType];
      if (!group || typeof group !== "object") continue;
      for (const itemKey of Object.keys(group)) {
        const oldVal = Number(group[itemKey]);
        if (!Number.isFinite(oldVal) || oldVal <= 0) continue;
        const driver = ITEM_DRIVERS[itemKey] || "finish";
        const factor = multipliers[driver] || multipliers.finish;
        group[itemKey] = roundPrice(oldVal * factor, oldVal);
        updatedItemCount += 1;
      }
    }
  }

  // 3) Donatıları güncelle (10 kalem)
  let updatedFixtureCount = 0;
  if (updatedData.donatilar && typeof updatedData.donatilar === "object") {
    for (const fixKey of Object.keys(updatedData.donatilar)) {
      const oldVal = Number(updatedData.donatilar[fixKey]);
      if (!Number.isFinite(oldVal) || oldVal <= 0) continue;
      const driver = ITEM_DRIVERS[fixKey] || "finish";
      const factor = multipliers[driver] || multipliers.finish;
      updatedData.donatilar[fixKey] = roundPrice(oldVal * factor, oldVal);
      updatedFixtureCount += 1;
    }
  }

  if (process.env.DRY_RUN === "1") {
    console.log(`[DRY-RUN] ${updatedItemCount} malzeme ve ${updatedFixtureCount} donatı hesaplandı.`);
    console.log("[DRY-RUN] Yeni göstergeler:", JSON.stringify(updatedData.gostergeler));
    console.log("[DRY-RUN] lastUpdated:", updatedData.lastUpdated);
    process.exit(0);
  }

  // Atomik yazım (önce geçici dosyaya yaz, JSON doğrula, sonra değiştir)
  const serialized = JSON.stringify(updatedData, null, 2) + "\n";
  JSON.parse(serialized); // JSON bütünlük kontrolü

  const tmpPath = `${PRICES_FILE}.tmp`;
  fs.writeFileSync(tmpPath, serialized, "utf8");
  fs.renameSync(tmpPath, PRICES_FILE);

  console.log(
    `[OK] fiyatlar.json güncellendi (${updatedItemCount} malzeme, ${updatedFixtureCount} donatı, lastUpdated: ${updatedData.lastUpdated}).`
  );
}

main().catch((err) => {
  console.warn("[WARN] Beklenmeyen hata yakalandı, mevcut fiyatlar.json korundu:", err && err.message ? err.message : err);
  process.exit(0);
});
