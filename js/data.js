export const BOT_PROFILES = {
  easy: {
    label: "Kolay",
    buyBuffer: 35000,
    buildBuffer: 65000,
    maxHousesGoal: 2,
    auctionMaxMult: 0.75,
    tradeKeepMult: 1.05,
    tradeOfferChance: 0.12
  },
  normal: {
    label: "Normal",
    buyBuffer: 15000,
    buildBuffer: 35000,
    maxHousesGoal: 5,
    auctionMaxMult: 1.15,
    tradeKeepMult: 1.35,
    tradeOfferChance: 0.30
  },
  hard: {
    label: "Zor",
    buyBuffer: 5000,
    buildBuffer: 18000,
    maxHousesGoal: 5,
    auctionMaxMult: 1.35,
    tradeKeepMult: 1.65,
    tradeOfferChance: 0.48
  }
};

export const PAWNS = [
  { icon: "🎩", name: "Şapka", color: "#e11d48" },   // Parlak Kırmızı
  { icon: "🚗", name: "Araba", color: "#2563eb" },   // Canlı Mavi
  { icon: "🚢", name: "Vapur", color: "#16a34a" },   // Zümrüt Yeşili
  { icon: "🐕", name: "Köpek", color: "#eab308" },   // Altın Sarısı
  { icon: "✈️", name: "Uçak", color: "#9333ea" },   // Mor
  { icon: "🎸", name: "Gitar", color: "#ea580c" }    // Turuncu
];

export const GROUP_COLORS = {
  brown: "#78350f",
  lightblue: "#0284c7",
  pink: "#db2777",
  orange: "#ea580c",
  red: "#dc2626",
  yellow: "#ca8a04",
  green: "#16a34a",
  darkblue: "#1d4ed8",
  station: "#334155",
  utility: "#475569"
};

export const GROUP_LABELS = {
  brown: "Kahverengi Grup",
  lightblue: "Açık Mavi Grup",
  pink: "Pembe Grup",
  orange: "Turuncu Grup",
  red: "Kırmızı Grup",
  yellow: "Sarı Grup",
  green: "Yeşil Grup",
  darkblue: "Lacivert Grup",
  station: "İskele & Garlar",
  utility: "Kamu İdareleri"
};

export const GROUP_ORDER = ["brown", "lightblue", "pink", "orange", "red", "yellow", "green", "darkblue", "station", "utility"];
export const MAX_HOUSES = 32;
export const MAX_HOTELS = 12;
export const TURN_DURATION_MS = 60000;
export const SINGLE_SAVE_KEY = "medipoly_single_save_v1";

export const TILES = [
  { id: 0, name: "BAŞLANGIÇ", lines: ["BAŞLANGIÇ"], type: "go", desc: "Geçerken 20.000 maaş alırsın." },
  { id: 1, name: "Kasımpaşa", lines: ["Kasımpaşa"], type: "prop", group: "brown", price: 6000, rent: [200, 1000, 3000, 9000, 16000, 25000], houseCost: 5000 },
  { id: 2, name: "Kamu Fonu", lines: ["Kamu", "Fonu"], type: "community" },
  { id: 3, name: "Dolapdere", lines: ["Dolapdere"], type: "prop", group: "brown", price: 6000, rent: [400, 2000, 6000, 18000, 32000, 45000], houseCost: 5000 },
  { id: 4, name: "Gelir Vergisi", lines: ["Gelir", "Vergisi"], type: "tax", amount: 20000 },
  { id: 5, name: "Haydarpaşa Garı", lines: ["Haydar-", "paşa"], type: "station", group: "station", price: 20000, customIcon: "🚂" },
  { id: 6, name: "Sultanahmet", lines: ["Sultan-", "ahmet"], type: "prop", group: "lightblue", price: 10000, rent: [600, 3000, 9000, 27000, 40000, 55000], houseCost: 5000 },
  { id: 7, name: "Şans", lines: ["Şans"], type: "chance" },
  { id: 8, name: "Karaköy", lines: ["Karaköy"], type: "prop", group: "lightblue", price: 10000, rent: [600, 3000, 9000, 27000, 40000, 55000], houseCost: 5000 },
  { id: 9, name: "Sirkeci", lines: ["Sirkeci"], type: "prop", group: "lightblue", price: 12000, rent: [800, 4000, 10000, 30000, 45000, 60000], houseCost: 5000 },
  { id: 10, name: "KODES / Ziyaret", lines: ["KODES"], type: "jail", desc: "Ziyaretçiysen sorun yok; mahkumsan çift zar at veya 5.000 kefalet öde." },
  { id: 11, name: "Beyoğlu", lines: ["Beyoğlu"], type: "prop", group: "pink", price: 14000, rent: [1000, 5000, 15000, 45000, 62500, 75000], houseCost: 10000 },
  { id: 12, name: "Elektrik İdaresi", lines: ["Elektrik", "İdaresi"], type: "utility", group: "utility", price: 15000 },
  { id: 13, name: "Beşiktaş", lines: ["Beşiktaş"], type: "prop", group: "pink", price: 14000, rent: [1000, 5000, 15000, 45000, 62500, 75000], houseCost: 10000 },
  { id: 14, name: "Taksim", lines: ["Taksim"], type: "prop", group: "pink", price: 16000, rent: [1200, 6000, 18000, 50000, 70000, 90000], houseCost: 10000 },
  { id: 15, name: "Kadıköy İskelesi", lines: ["Kadıköy", "İskelesi"], type: "station", group: "station", price: 20000, customIcon: "🚢" },
  { id: 16, name: "Harbiye", lines: ["Harbiye"], type: "prop", group: "orange", price: 18000, rent: [1400, 7000, 20000, 55000, 75000, 95000], houseCost: 10000 },
  { id: 17, name: "Kamu Fonu", lines: ["Kamu", "Fonu"], type: "community" },
  { id: 18, name: "Şişli", lines: ["Şişli"], type: "prop", group: "orange", price: 18000, rent: [1400, 7000, 20000, 55000, 75000, 95000], houseCost: 10000 },
  { id: 19, name: "Mecidiyeköy", lines: ["Mecidiyeköy"], type: "prop", group: "orange", price: 20000, rent: [1600, 8000, 22000, 60000, 80000, 100000], houseCost: 10000 },
  { id: 20, name: "ÜCRETSİZ OTOPARK", lines: ["OTOPARK"], type: "parking", desc: "Güvenli dinlenme alanı. Vergi havuzu açıksa ortada biriken parayı alırsın." },
  { id: 21, name: "Bostancı", lines: ["Bostancı"], type: "prop", group: "red", price: 22000, rent: [1800, 9000, 25000, 70000, 87500, 105000], houseCost: 15000 },
  { id: 22, name: "Şans", lines: ["Şans"], type: "chance" },
  { id: 23, name: "Erenköy", lines: ["Erenköy"], type: "prop", group: "red", price: 22000, rent: [1800, 9000, 25000, 70000, 87500, 105000], houseCost: 15000 },
  { id: 24, name: "Caddebostan", lines: ["Cadde-", "bostan"], type: "prop", group: "red", price: 24000, rent: [2000, 10000, 30000, 75000, 92500, 110000], houseCost: 15000 },
  { id: 25, name: "Kabataş İskelesi", lines: ["Kabataş", "İskelesi"], type: "station", group: "station", price: 20000, customIcon: "🚢" },
  { id: 26, name: "Nişantaşı", lines: ["Nişantaşı"], type: "prop", group: "yellow", price: 26000, rent: [2200, 11000, 33000, 80000, 97500, 115000], houseCost: 15000 },
  { id: 27, name: "Teşvikiye", lines: ["Teşvikiye"], type: "prop", group: "yellow", price: 26000, rent: [2200, 11000, 33000, 80000, 97500, 115000], houseCost: 15000 },
  { id: 28, name: "Sular İdaresi", lines: ["Sular", "İdaresi"], type: "utility", group: "utility", price: 15000 },
  { id: 29, name: "Maçka", lines: ["Maçka"], type: "prop", group: "yellow", price: 28000, rent: [2400, 12000, 36000, 85000, 102500, 120000], houseCost: 15000 },
  { id: 30, name: "KODESE GİR", lines: ["KODESE", "GİR"], type: "gotojail", desc: "Doğrudan Kodes'e gönderilirsin!" },
  { id: 31, name: "Levent", lines: ["Levent"], type: "prop", group: "green", price: 30000, rent: [2600, 13000, 39000, 90000, 110000, 127500], houseCost: 20000 },
  { id: 32, name: "Etiler", lines: ["Etiler"], type: "prop", group: "green", price: 30000, rent: [2600, 13000, 39000, 90000, 110000, 127500], houseCost: 20000 },
  { id: 33, name: "Kamu Fonu", lines: ["Kamu", "Fonu"], type: "community" },
  { id: 34, name: "Bebek", lines: ["Bebek"], type: "prop", group: "green", price: 32000, rent: [2800, 15000, 45000, 100000, 120000, 140000], houseCost: 20000 },
  { id: 35, name: "Üsküdar İskelesi", lines: ["Üsküdar", "İskelesi"], type: "station", group: "station", price: 20000, customIcon: "🚢" },
  { id: 36, name: "Şans", lines: ["Şans"], type: "chance" },
  { id: 37, name: "Yeniköy", lines: ["Yeniköy"], type: "prop", group: "darkblue", price: 35000, rent: [3500, 17500, 50000, 110000, 130000, 150000], houseCost: 20000 },
  { id: 38, name: "Lüks Vergisi", lines: ["Lüks", "Vergisi"], type: "tax", amount: 10000 },
  { id: 39, name: "Tarabya", lines: ["Tarabya"], type: "prop", group: "darkblue", price: 40000, rent: [5000, 20000, 60000, 140000, 170000, 200000], houseCost: 20000 }
];

export const CHANCE_CARDS = [
  { text: "Başlangıç noktasına ilerle ve 20.000 maaş al!", action: "move", target: 0 },
  { text: "Yeniköy'e ilerle. Başlangıçtan geçersen 20.000 al.", action: "move", target: 37 },
  { text: "Beyoğlu'na ilerle. Başlangıçtan geçersen 20.000 al.", action: "move", target: 11 },
  { text: "En yakın İdare'ye (Elektrik/Sular) ilerle. Sahibi varsa zar atıp 1000 katını öde!", action: "nearest_utility" },
  { text: "En yakın İskele/Gar'a ilerle. Sahibi varsa kirasının 2 katını öde!", action: "nearest_station" },
  { text: "En yakın İskele/Gar'a ilerle. Sahibi varsa kirasının 2 katını öde!", action: "nearest_station" },
  { text: "Banka sana 5.000 temettü ödedi.", action: "money", amount: 5000 },
  { text: "Kodes'ten Ücretsiz Çıkış Kartı kazandın!", action: "jailcard" },
  { text: "3 hane geri git.", action: "back", steps: 3 },
  { text: "Doğrudan Kodes'e gir! Başlangıçtan geçsen bile 20.000 alamazsın.", action: "jail" },
  { text: "Genel tamirat yap: Her ev için 2.500, her otel için 10.000 öde.", action: "repairs", perHouse: 2500, perHotel: 10000 },
  { text: "Hız cezası! 1.500 öde.", action: "money", amount: -1500 },
  { text: "Kadıköy İskelesi'ne git. Başlangıçtan geçersen 20.000 al.", action: "move", target: 15 },
  { text: "Tarabya'ya ilerle!", action: "move", target: 39 },
  { text: "Yönetim Kurulu Başkanı seçildin! Her oyuncuya 5.000 öde.", action: "pay_all", amount: 5000 },
  { text: "İnşaat kredisi vadesi doldu! Bankadan 15.000 tahsil et.", action: "money", amount: 15000 }
];

export const COMMUNITY_CARDS = [
  { text: "Başlangıç noktasına ilerle ve 20.000 al!", action: "move", target: 0 },
  { text: "Banka hatası lehine sonuçlandı! 20.000 tahsil et.", action: "money", amount: 20000 },
  { text: "Doktor vizite ücreti: 5.000 öde.", action: "money", amount: -5000 },
  { text: "Hisse senedi satışından 5.000 kâr elde ettin.", action: "money", amount: 5000 },
  { text: "Kodes'ten Ücretsiz Çıkış Kartı kazandın!", action: "jailcard" },
  { text: "Doğrudan Kodes'e gir! Başlangıçtan geçsen bile 20.000 alamazsın.", action: "jail" },
  { text: "Doğum günün kutlu olsun! Her oyuncudan 1.000 hediye topla.", action: "collect_all", amount: 1000 },
  { text: "Vergi iadesi! Bankadan 2.000 tahsil et.", action: "money", amount: 2000 },
  { text: "Yıllık gelir fonu vadesi doldu! 10.000 al.", action: "money", amount: 10000 },
  { text: "Hayat sigortası vadesi doldu! 10.000 al.", action: "money", amount: 10000 },
  { text: "Hastane masrafı: 10.000 öde.", action: "money", amount: -10000 },
  { text: "Okul ve eğitim masrafı: 5.000 öde.", action: "money", amount: -5000 },
  { text: "Danışmanlık ücreti tahsil et: 2.500 al.", action: "money", amount: 2500 },
  { text: "Yol bakım ve onarım vergisi: Her ev için 4.000, her otel için 11.500 öde.", action: "repairs", perHouse: 4000, perHotel: 11500 },
  { text: "Güzellik yarışmasında ikinci oldun, 1.000 kazandın.", action: "money", amount: 1000 },
  { text: "Miras kaldı! 10.000 kazandın.", action: "money", amount: 10000 }
];