/**
 * The market today (0146): every listed EGX stock with its latest price, the close before it and the change, and the
 * main indices — read automatically during the session (about 15 minutes late) and after the close. The sector and
 * industry are the price source's classification, kept in English and shown translated.
 */
import type { IsoDate } from '../dates';
import { currentLanguage, t, t as tl } from '../i18n';

export interface MarketTodayStock {
  symbol: string;
  nameAr: string | null;
  nameEn: string | null;
  /** The source's classification in English (sectorLabel / industryLabel show it translated). */
  sector: string | null;
  industry: string | null;
  /** The latest price: a reading during the session, or the day's close. */
  price: string;
  /** The close of the trading day before `date` (null when none is kept). */
  previousClose: string | null;
  change: string | null;
  /** Percent, two decimals ("-1.25"). */
  changePercent: string | null;
  /** The day's open / high / low / volume (closes only). */
  open: string | null;
  high: string | null;
  low: string | null;
  volume: string | null;
  /** The trading day of `price`, and its Cairo time ("HH:MM"), or null for the day's close. */
  date: IsoDate;
  time: string | null;
  /** In one of your active portfolios. */
  held: boolean;
}

export interface MarketTodayIndex {
  id: string;
  name: string;
  price: string;
  previousClose: string | null;
  change: string | null;
  changePercent: string | null;
  date: IsoDate;
  time: string | null;
}

export interface MarketToday {
  /** The service the latest prices came from, and when they arrived (null before the first fetch). */
  source: string | null;
  fetchedAt: string | null;
  /** How far behind the market the prices run. */
  delayMinutes: number;
  stocks: MarketTodayStock[];
  indices: MarketTodayIndex[];
}

/** The source's sectors, in Arabic. */
const SECTORS: Readonly<Record<string, string>> = {
  Finance: tl('مالية'),
  'Process Industries': tl('صناعات تحويلية'),
  'Non-Energy Minerals': tl('مواد بناء ومعادن'),
  'Industrial Services': tl('خدمات صناعية'),
  'Consumer Non-Durables': tl('سلع استهلاكية غير معمرة'),
  'Consumer Services': tl('خدمات استهلاكية'),
  'Producer Manufacturing': tl('تصنيع وإنتاج'),
  'Health Technology': tl('أدوية وتكنولوجيا صحية'),
  'Distribution Services': tl('خدمات التوزيع'),
  'Technology Services': tl('خدمات التكنولوجيا'),
  'Consumer Durables': tl('سلع استهلاكية معمرة'),
  'Health Services': tl('خدمات صحية'),
  'Retail Trade': tl('تجارة التجزئة'),
  Transportation: tl('النقل'),
  Utilities: tl('المرافق'),
  'Commercial Services': tl('خدمات تجارية'),
  Communications: tl('الاتصالات'),
  'Energy Minerals': tl('البترول والغاز'),
  'Electronic Technology': tl('تكنولوجيا إلكترونية'),
  Miscellaneous: tl('متنوع'),
  Government: tl('حكومي'),
};

/** The source's industries, in Arabic. */
const INDUSTRIES: Readonly<Record<string, string>> = {
  'Real Estate Development': tl('التطوير العقاري'),
  'Agricultural Commodities/Milling': tl('السلع الزراعية والمطاحن'),
  'Engineering & Construction': tl('الهندسة والمقاولات'),
  'Construction Materials': tl('مواد البناء'),
  'Investment Banks/Brokers': tl('بنوك الاستثمار والوساطة'),
  'Pharmaceuticals: Major': tl('الأدوية'),
  'Pharmaceuticals: Other': tl('أدوية أخرى'),
  'Regional Banks': tl('البنوك'),
  'Major Banks': tl('البنوك الكبرى'),
  'Chemicals: Agricultural': tl('الأسمدة والكيماويات الزراعية'),
  'Chemicals: Specialty': tl('كيماويات متخصصة'),
  'Chemicals: Major Diversified': tl('كيماويات متنوعة'),
  'Investment Managers': tl('إدارة الاستثمار'),
  'Financial Conglomerates': tl('مجموعات مالية'),
  'Finance/Rental/Leasing': tl('التمويل والتأجير'),
  'Containers/Packaging': tl('العبوات والتغليف'),
  'Wholesale Distributors': tl('تجارة الجملة'),
  'Hotels/Resorts/Cruise lines': tl('الفنادق والمنتجعات'),
  'Food: Specialty/Candy': tl('أغذية متخصصة وحلويات'),
  'Food: Meat/Fish/Dairy': tl('اللحوم والأسماك والألبان'),
  'Food: Major Diversified': tl('أغذية متنوعة'),
  'Food Retail': tl('تجزئة الأغذية'),
  'Food Distributors': tl('توزيع الأغذية'),
  'Building Products': tl('منتجات البناء'),
  'Packaged Software': tl('البرمجيات'),
  'Other Consumer Services': tl('خدمات استهلاكية أخرى'),
  Homebuilding: tl('الإسكان والتشييد'),
  'Other Transportation': tl('نقل آخر'),
  'Marine Shipping': tl('النقل البحري'),
  'Metal Fabrication': tl('تشكيل المعادن'),
  'Miscellaneous Commercial Services': tl('خدمات تجارية متنوعة'),
  Steel: tl('الحديد والصلب'),
  Aluminum: tl('الألومنيوم'),
  'Hospital/Nursing Management': tl('المستشفيات'),
  'Medical/Nursing Services': tl('الخدمات الطبية'),
  'Medical Distributors': tl('توزيع المستلزمات الطبية'),
  'Services to the Health Industry': tl('خدمات القطاع الصحي'),
  Textiles: tl('المنسوجات'),
  'Apparel/Footwear': tl('الملابس والأحذية'),
  'Home Furnishings': tl('الأثاث المنزلي'),
  'Household/Personal Care': tl('المنظفات والعناية الشخصية'),
  'Electric Utilities': tl('الكهرباء'),
  'Gas Distributors': tl('توزيع الغاز'),
  'Alternative Power Generation': tl('الطاقة البديلة'),
  'Oil Refining/Marketing': tl('تكرير وتسويق البترول'),
  'Information Technology Services': tl('خدمات تكنولوجيا المعلومات'),
  'Internet Software/Services': tl('خدمات الإنترنت'),
  'Specialty Telecommunications': tl('اتصالات متخصصة'),
  'Major Telecommunications': tl('الاتصالات'),
  'Wireless Telecommunications': tl('الاتصالات اللاسلكية'),
  'Electrical Products': tl('المنتجات الكهربائية'),
  'Electronic Components': tl('المكونات الإلكترونية'),
  'Electronics Distributors': tl('توزيع الإلكترونيات'),
  'Industrial Machinery': tl('الآلات الصناعية'),
  'Industrial Specialties': tl('منتجات صناعية متخصصة'),
  'Industrial Conglomerates': tl('مجموعات صناعية'),
  'Specialty Stores': tl('متاجر متخصصة'),
  'Pulp & Paper': tl('الورق'),
  'Commercial Printing/Forms': tl('الطباعة التجارية'),
  'Publishing: Books/Magazines': tl('النشر'),
  'Property/Casualty Insurance': tl('تأمين الممتلكات'),
  'Life/Health Insurance': tl('تأمين الحياة والصحة'),
  'Multi-Line Insurance': tl('التأمين'),
  'Investment Trusts/Mutual Funds': tl('صناديق الاستثمار'),
  'Real Estate Investment Trusts': tl('صناديق الاستثمار العقاري'),
  'Movies/Entertainment': tl('الترفيه'),
  Tobacco: tl('التبغ'),
};

/** A classification as shown: the source's own English in English; in Arabic translated when known, else as the source wrote it. */
const label = (names: Readonly<Record<string, string>>, value: string | null | undefined): string | null =>
  !value ? null : currentLanguage() === 'en' || !names[value] ? value : t(names[value]);
export const sectorLabel = (sector: string | null | undefined): string | null => label(SECTORS, sector);
export const industryLabel = (industry: string | null | undefined): string | null => label(INDUSTRIES, industry);
