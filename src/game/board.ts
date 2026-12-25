export type SetId = "BR" | "EG" | "IT" | "DE" | "CN" | "FR" | "UK" | "US";
export type TileKind = "corner" | "city" | "airport" | "utility" | "treasure" | "surprise" | "tax";

export interface TileDef {
  name: string;
  kind: TileKind;
  price?: number;
  set?: SetId;
  rent?: number; // base rent for cities
  taxPercent?: number;
  taxFlat?: number;
}

export const SETS: Record<SetId, { label: string; color: string; flag: string[]; vertical?: boolean; buildCost: number }> = {
  BR: { label: "البرازيل", color: "#77604A", flag: ["#009739", "#FEDD00", "#012169"], buildCost: 50 },
  EG: { label: "مصر", color: "#46687A", flag: ["#CE1126", "#FFFFFF", "#000000"], buildCost: 50 },
  IT: { label: "إيطاليا", color: "#8A6A70", flag: ["#009246", "#FFFFFF", "#CE2B37"], vertical: true, buildCost: 100 },
  DE: { label: "ألمانيا", color: "#96714E", flag: ["#000000", "#DD0000", "#FFCE00"], buildCost: 100 },
  CN: { label: "الصين", color: "#8A4E4E", flag: ["#DE2910", "#FFDE00"], buildCost: 150 },
  FR: { label: "فرنسا", color: "#8F8558", flag: ["#0055A4", "#FFFFFF", "#EF4135"], vertical: true, buildCost: 150 },
  UK: { label: "بريطانيا", color: "#5C7260", flag: ["#012169", "#FFFFFF", "#C8102E"], buildCost: 200 },
  US: { label: "أمريكا", color: "#4E6482", flag: ["#B22234", "#FFFFFF", "#3C3B6E"], buildCost: 200 },
};

const city = (name: string, price: number, set: SetId, rent: number): TileDef => ({ name, kind: "city", price, set, rent });
const air = (name: string): TileDef => ({ name, kind: "airport", price: 200 });
const util = (name: string): TileDef => ({ name, kind: "utility", price: 150 });

// خريطة البلدان القليلة — 40 خانة، مصر مكان إسرائيل
export const TILES: TileDef[] = [
  { name: "البداية", kind: "corner" },
  city("سلفادور", 60, "BR", 2),
  { name: "كنز", kind: "treasure" },
  city("ريو", 60, "BR", 4),
  { name: "ضريبة 10%", kind: "tax", taxPercent: 10 },
  air("مطار القاهرة"),
  city("إسكندرية", 100, "EG", 6),
  city("الجيزة", 110, "EG", 6),
  { name: "مفاجأة", kind: "surprise" },
  city("القاهرة", 120, "EG", 8),
  { name: "السجن", kind: "corner" },
  city("فينيسيا", 130, "IT", 10),
  util("شركة الكهربا"),
  city("ميلانو", 140, "IT", 10),
  city("روما", 160, "IT", 12),
  air("مطار ميونخ"),
  city("فرانكفورت", 180, "DE", 14),
  { name: "كنز", kind: "treasure" },
  city("ميونخ", 190, "DE", 14),
  city("برلين", 200, "DE", 16),
  { name: "إجازة", kind: "corner" },
  city("شنتشن", 210, "CN", 18),
  { name: "مفاجأة", kind: "surprise" },
  city("بكين", 220, "CN", 18),
  city("شنغهاي", 240, "CN", 20),
  air("مطار باريس"),
  city("ليون", 260, "FR", 22),
  util("شركة المية"),
  city("تولوز", 270, "FR", 22),
  city("باريس", 280, "FR", 24),
  { name: "روح السجن", kind: "corner" },
  city("ليفربول", 290, "UK", 26),
  city("مانشستر", 300, "UK", 26),
  { name: "كنز", kind: "treasure" },
  city("لندن", 320, "UK", 28),
  air("مطار نيويورك"),
  { name: "مفاجأة", kind: "surprise" },
  city("سان فرانسيسكو", 360, "US", 35),
  { name: "ضريبة $75", kind: "tax", taxFlat: 75 },
  city("نيويورك", 400, "US", 50),
];

export const POS = { start: 0, prison: 10, vacation: 20, goPrison: 30 };
export const AIRPORT_RENT = [0, 25, 50, 100, 200];
export const HOUSE_MULT = [5, 15, 45, 60, 75]; // 1..4 houses, hotel

export function tileRC(i: number): [number, number] {
  if (i <= 10) return [i, 0];
  if (i <= 20) return [10, i - 10];
  if (i <= 30) return [10 - (i - 20), 10];
  return [0, 10 - (i - 30)];
}
