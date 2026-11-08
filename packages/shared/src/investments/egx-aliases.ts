/**
 * Hand-kept names the Egyptian press uses for listed companies (Arabic and
 * English), on top of the reference list's English names. Reviewed against
 * real headlines (Step E.1): a short name is listed only when it does not
 * also name something else.
 *
 * Deliberately NOT aliases:
 * - "Elsewedy" / "السويدي" alone: also Elsewedy University, Academy and
 *   Education, which are not Elsewedy Electric (SWDY).
 * - "كليوباترا" alone: Ceramica Cleopatra is a football club.
 * - "تعليم", "سيرا", "جدوى", "فوري" variants that are ordinary words are kept
 *   only where the headline usage is unambiguous ("فوري" stays: the company is
 *   by far its main use in market headlines; see the tests).
 * - "اوراسكم" / "Orascom" alone: three listed companies (ORAS, ORHD, OIH).
 */
export const EGX_ALIASES: Readonly<Record<string, { en?: readonly string[]; ar?: readonly string[] }>> = {
  ABUK: { en: ['Abu Qir Fertilizers', 'Abou Kir Fertilizers'], ar: ['أبوقير للأسمدة', 'أبو قير للأسمدة'] },
  ADIB: { en: ['ADIB Egypt', 'Abu Dhabi Islamic Bank Egypt'], ar: ['مصرف أبوظبي الإسلامي', 'أبو ظبي الإسلامي', 'أبوظبي الإسلامي'] },
  AFMC: { en: ['Alexandria Flour Mills'], ar: ['مطاحن ومخابز الإسكندرية'] },
  ALCN: { en: ['Alexandria Container'], ar: ['الإسكندرية لتداول الحاويات', 'الإسكندرية للحاويات'] },
  AMOC: { en: ['Alexandria Mineral Oils', 'AMOC'], ar: ['الإسكندرية للزيوت المعدنية', 'أموك'] },
  ARCC: { en: ['Arabian Cement'], ar: ['العربية للأسمنت'] },
  BINV: { en: ['B Investments'], ar: ['بي إنفستمنتس'] },
  BONY: { en: ['Bonyan'], ar: ['بنيان للتنمية والتجارة'] },
  BTFH: { en: ['Beltone'], ar: ['بلتون'] },
  CCAP: { en: ['Qalaa Holdings', 'Qalaa'], ar: ['القلعة القابضة', 'القلعة للاستشارات المالية'] },
  CICH: { en: ['CI Capital'], ar: ['سي آي كابيتال'] },
  CIEB: { en: ['Credit Agricole Egypt'], ar: ['كريدي أجريكول'] },
  CIRA: { en: ['CIRA Education', 'CIRA'], ar: ['سيرا للتعليم'] },
  CLHO: { en: ['Cleopatra Hospital', 'Cleopatra Hospitals Group'], ar: ['مستشفى كليوباترا', 'مستشفيات كليوباترا'] },
  CNFN: { en: ['Contact Financial'], ar: ['كونتكت المالية'] },
  CPCI: { en: ['Cairo Pharmaceuticals'], ar: ['القاهرة للأدوية'] },
  CRST: { en: ['Crest Mark', 'Creast Mark', 'Crestmark'], ar: ['كريستمارك', 'كريست مارك'] },
  ELWA: { en: ['El Wadi'], ar: ['الوادي العالمية'] },
  SCTS: { en: ['Suez Canal for Technology Settling', 'Suez Canal Technology Settling'], ar: ['قناة السويس لتوطين التكنولوجيا'] },
  // Step E.3: misses found in a held-out sample of live headlines (first checked 2026-11-07 19:40–19:53 UTC).
  ADCI: { ar: ['العربية للأدوية'] },
  CSAG: { ar: ['القناة للتوكيلات الملاحية'] },
  EDFM: { ar: ['مطاحن شرق الدلتا'] },
  EFIC: { ar: ['المالية والصناعية المصرية'] },
  MHOT: { ar: ['مصر للفنادق'] },
  MICH: { ar: ['مصر لصناعة الكيماويات'] },
  MILS: { ar: ['مطاحن ومخابز شمال القاهرة', 'مطاحن شمال القاهرة'] },
  MPCI: { en: ['Memphis Pharmaceutical'], ar: ['ممفيس للأدوية'] },
  NCCW: { ar: ['النصر للأعمال المدنية'] },
  RKAZ: { en: ['Rekaz Holding'], ar: ['ركاز القابضة'] },
  TWSA: { ar: ['توسع للتخصيم'] },
  UEFM: { en: ['Upper Egypt Mills'], ar: ['مطاحن مصر العليا'] },
  WKOL: { en: ['Wadi Kom Ombo'], ar: ['وادي كوم أمبو'] },
  COMI: { en: ['CIB', 'Commercial International Bank'], ar: ['البنك التجاري الدولي', 'التجاري الدولي'] },
  EAST: { en: ['Eastern Company', 'Eastern Tobacco'], ar: ['الشرقية للدخان'] },
  EFID: { en: ['Edita'], ar: ['إيديتا'] },
  EFIH: { en: ['e-finance', 'efinance'], ar: ['إي فاينانس', 'اي فاينانس'] },
  EGAL: { en: ['Egypt Aluminum', 'Egyptalum'], ar: ['مصر للألومنيوم'] },
  EGCH: { en: ['Kima', 'Egyptian Chemical Industries'], ar: ['كيما'] },
  EKHOA: { en: ['Egypt Kuwait Holding'], ar: ['القابضة المصرية الكويتية'] },
  EMFD: { en: ['Emaar Misr'], ar: ['إعمار مصر'] },
  ESRS: { en: ['Ezz Steel'], ar: ['حديد عز', 'عز للصلب'] },
  ETEL: { en: ['Telecom Egypt'], ar: ['المصرية للاتصالات'] },
  ETRS: { en: ['Egytrans'], ar: ['ايجيترانس', 'إيجيترانس'] },
  EXPA: { en: ['Export Development Bank', 'EBank'], ar: ['البنك المصري لتنمية الصادرات'] },
  FAIT: { en: ['Faisal Islamic Bank'], ar: ['بنك فيصل الإسلامي'] },
  FWRY: { en: ['Fawry'], ar: ['فوري'] },
  GBCO: { en: ['GB Corp', 'GB Auto'], ar: ['جي بي كورب', 'جي بي أوتو'] },
  GDWA: { en: ['Gadwa'], ar: ['جدوى للتنمية الصناعية'] },
  HDBK: { en: ['Housing and Development Bank', 'HDB'], ar: ['بنك التعمير والإسكان'] },
  HELI: { en: ['Heliopolis Housing', 'Misr El-Gedida'], ar: ['مصر الجديدة للإسكان والتعمير', 'مصر الجديدة للإسكان'] },
  HRHO: { en: ['EFG Hermes', 'EFG Holding'], ar: ['إي إف جي القابضة', 'اي اف جي القابضة', 'إي إف جي هيرميس', 'هيرميس'] },
  IRAX: { en: ['Ezz Dekheila', 'Ezz Aldekhela'], ar: ['عز الدخيلة'] },
  ISMQ: { en: ['Iron and Steel for Mines and Quarries'], ar: ['الحديد والصلب للمناجم'] },
  ISPH: { en: ['Ibnsina Pharma', 'Ibn Sina Pharma'], ar: ['ابن سينا فارما', 'ابن سينا'] },
  JUFO: { en: ['Juhayna'], ar: ['جهينة'] },
  KORA: { en: ['Korra Energi'], ar: ['كورا للطاقة', 'كورا إنرجي'] },
  MASR: { en: ['Madinet Masr', 'Madinet Nasr Housing'], ar: ['مدينة مصر', 'مدينة مصر للإسكان', 'مدينة نصر للإسكان'] },
  MCQE: { en: ['Misr Cement Qena'], ar: ['مصر للأسمنت قنا'] },
  MFPC: { en: ['MOPCO', 'Misr Fertilizers Production'], ar: ['موبكو', 'مصر لإنتاج الأسمدة'] },
  MIPH: { en: ['Minapharm'], ar: ['مينافارم'] },
  MPRC: { en: ['Media Production City', 'EMPC'], ar: ['مدينة الإنتاج الإعلامي'] },
  MTIE: { en: ['MM Group'], ar: ['إم إم جروب', 'ام ام جروب'] },
  OCDI: { en: ['SODIC'], ar: ['سوديك'] },
  // Both Arabic spellings are used (أوراسكم / أوراسكوم); the bare name stays unmatched.
  OIH: { en: ['Orascom Investment Holding'], ar: ['أوراسكم للاستثمار', 'أوراسكوم للاستثمار'] },
  OLFI: { en: ['Obour Land'], ar: ['عبور لاند'] },
  ORAS: { en: ['Orascom Construction'], ar: ['أوراسكم كونستراكشون', 'أوراسكم للإنشاءات', 'أوراسكوم كونستراكشون', 'أوراسكوم للإنشاءات'] },
  ORHD: { en: ['Orascom Development'], ar: ['أوراسكم للتنمية', 'أوراسكوم للتنمية'] },
  ORWE: { en: ['Oriental Weavers'], ar: ['النساجون الشرقيون'] },
  PHDC: { en: ['Palm Hills Developments', 'Palm Hills'], ar: ['بالم هيلز'] },
  POUL: { en: ['Cairo Poultry'], ar: ['القاهرة للدواجن'] },
  PRDC: { en: ['PRE Group'], ar: ['بايونيرز بروبرتيز'] },
  QNBA: { en: ['QNB Egypt', 'QNB Alahli'], ar: ['كيو إن بي مصر', 'بنك قطر الوطني'] },
  RAYA: { en: ['Raya Holding'], ar: ['راية القابضة'] },
  RMDA: { en: ['Rameda'], ar: ['راميدا'] },
  SAIB: { en: ['SAIB Bank'] },
  SAUD: { en: ['Al Baraka Bank Egypt'], ar: ['بنك البركة'] },
  SIPC: { en: ['Sabaa International', 'Sabaa Pharmaceutical'], ar: ['سبأ الدولية'] },
  SKPC: { en: ['Sidi Kerir', 'SIDPEC'], ar: ['سيدي كرير', 'سيدبك'] },
  SPMD: { en: ['Speed Medical'], ar: ['سبيد ميديكال'] },
  SUGR: { en: ['Delta Sugar'], ar: ['الدلتا للسكر'] },
  SWDY: { en: ['Elsewedy Electric'], ar: ['السويدي إليكتريك', 'السويدي اليكتريك'] },
  TALM: { en: ['Taaleem'], ar: ['تعليم لخدمات الإدارة'] },
  TAQA: { en: ['TAQA Arabia'], ar: ['طاقة عربية'] },
  TMGH: { en: ['Talaat Moustafa', 'TMG Holding'], ar: ['طلعت مصطفى'] },
  VALU: { en: ['valU', 'U Consumer Finance'], ar: ['فاليو'] },
};

/** Upper-case words that are tickers but appear in headlines as ordinary words or acronyms. */
export const TICKER_STOP_WORDS: ReadonlySet<string> = new Set([
  'EAST', 'AUTO', 'ARAB', 'ALEX', 'ELEC', 'CANA', 'COPR', 'BONY', 'BIGP', 'DOMT', 'MASR', 'UNIT', 'ATLC', 'AMER', 'SCEM', 'NINH', 'MOIL', 'ROTO', 'PACH', 'MENA', 'GCC', 'IPO', 'CEO', 'GDP',
  // Also Abu Dhabi's TAQA (not listed on EGX); TAQA Arabia is matched by its name ("TAQA Arabia", "طاقة عربية").
  'TAQA',
]);

/** Headlines about sports: a club named after a company is not the company (e.g. "سيراميكا كليوباترا … أبو قير للأسمدة"). */
// Whole words / phrases of the normalized headline (normalizeText: أ→ا, ة→ه, ى→ي).
export const SPORTS_TERMS: readonly string[] = ['league', 'cup', 'match', 'club', 'football', 'الدوري', 'كاس', 'مباراه', 'يتاهل', 'تاهل', 'الفوز علي', 'منتخب', 'نادي', 'ريمونتادا'];
