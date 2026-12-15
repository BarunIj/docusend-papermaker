import type { ReadinessChecklist, ReadinessItem } from "./schema";

type Rule = readonly [title: string, ...phrases: string[]];
type Preset = readonly [label: string, ...rules: Rule[]];

const CORE_RULES = [
  [
    "Corporate",
    "entity",
    "Formation and governing documents",
    "articles of incorporation",
    "certificate of incorporation",
    "operating agreement",
    "articles of association",
  ],
  [
    "Corporate",
    "ownership",
    "Ownership and capitalization",
    "cap table",
    "capitalization table",
    "share register",
    "stock ledger",
  ],
  [
    "Corporate",
    "approvals",
    "Board and shareholder approvals",
    "board minutes",
    "shareholder resolutions",
    "board consents",
  ],
  [
    "Financial",
    "statements",
    "Annual financial statements",
    "financial statements",
    "income statement",
    "balance sheet",
    "p and l",
    "p&l",
  ],
  [
    "Financial",
    "forecast",
    "Budget and financial forecast",
    "financial model",
    "financial forecast",
    "operating budget",
  ],
  [
    "Financial",
    "tax",
    "Tax filings",
    "tax return",
    "tax returns",
    "corporate tax filing",
  ],
  [
    "Financial",
    "debt",
    "Debt and financing schedule",
    "debt schedule",
    "credit agreement",
    "loan facility",
  ],
  [
    "Commercial",
    "customers",
    "Customer concentration",
    "customer concentration",
    "revenue by customer",
    "top customers",
  ],
  [
    "Commercial",
    "suppliers",
    "Key suppliers and vendor commitments",
    "top vendors",
    "supplier agreements",
    "key suppliers",
  ],
  [
    "Legal",
    "contracts",
    "Material contracts",
    "material contracts",
    "master services agreement",
    "customer agreements",
    "contract register",
  ],
  [
    "Legal",
    "disputes",
    "Litigation and claims disclosure",
    "litigation schedule",
    "litigation disclosure",
    "claims register",
  ],
  [
    "Legal",
    "insurance",
    "Insurance policies and coverage",
    "insurance policies",
    "insurance coverage",
    "certificate of insurance",
  ],
  [
    "People",
    "staffing",
    "Employee roster and organization",
    "employee roster",
    "employee census",
    "organizational chart",
    "org chart",
  ],
  [
    "People",
    "employment",
    "Employment and incentive agreements",
    "employment agreements",
    "incentive plan",
    "equity incentive plan",
  ],
  [
    "Technology",
    "ip",
    "IP register and assignments",
    "ip register",
    "patent portfolio",
    "ip assignment",
    "trademark register",
  ],
  [
    "Technology",
    "security",
    "Security and privacy controls",
    "security policies",
    "privacy policy",
    "soc 2",
    "information security policy",
  ],
] as const;

const INDUSTRY_PRESETS = {
  "Technology and telecom": {
    saas: [
      "Software as a service",
      [
        "Recurring revenue and retention cohorts",
        "arr bridge",
        "net revenue retention",
        "recurring revenue cohorts",
      ],
      [
        "Subscription and renewal schedule",
        "subscription schedule",
        "renewal schedule",
        "subscription backlog",
      ],
    ],
    cybersecurity: [
      "Cybersecurity products",
      [
        "Independent product security assessments",
        "product penetration test",
        "third party security assessment",
      ],
      [
        "Vulnerability disclosure and remediation record",
        "vulnerability disclosure policy",
        "vulnerability remediation log",
      ],
    ],
    "managed-it": [
      "Managed IT services",
      [
        "Managed service customer SLAs",
        "managed services sla",
        "service level schedule",
      ],
      [
        "Service desk operations and escalations",
        "service desk metrics",
        "ticket escalation report",
      ],
    ],
    "cloud-infrastructure": [
      "Cloud and data center infrastructure",
      [
        "Data center or platform capacity",
        "rack capacity",
        "compute capacity plan",
        "data center utilization",
      ],
      [
        "Colocation and energy commitments",
        "colocation agreements",
        "power capacity agreement",
      ],
    ],
    "ai-data": [
      "AI and data products",
      [
        "Data provenance and licensing",
        "training data register",
        "dataset licenses",
        "data provenance",
      ],
      [
        "Model evaluations and deployment controls",
        "model evaluation report",
        "model inventory",
        "ai deployment policy",
      ],
    ],
    semiconductors: [
      "Semiconductors",
      [
        "Foundry and packaging agreements",
        "foundry agreement",
        "assembly and test agreement",
        "osat agreement",
      ],
      [
        "Tape-out, yield, and qualification reports",
        "tape out schedule",
        "wafer yield report",
        "silicon qualification",
      ],
    ],
    telecom: [
      "Telecommunications",
      [
        "Spectrum and carrier licenses",
        "spectrum licenses",
        "carrier authorization",
      ],
      [
        "Network interconnect and capacity contracts",
        "interconnection agreement",
        "network capacity agreement",
      ],
    ],
  },
  "Financial services": {
    banking: [
      "Commercial banking",
      [
        "Loan portfolio and credit quality",
        "loan tape",
        "nonperforming loan report",
        "credit quality report",
      ],
      [
        "Capital and liquidity reporting",
        "regulatory capital report",
        "liquidity coverage report",
      ],
    ],
    "credit-union": [
      "Credit unions",
      [
        "Membership and field-of-membership records",
        "field of membership",
        "credit union member report",
      ],
      [
        "Member share and delinquency schedules",
        "member share balances",
        "member loan delinquency",
      ],
    ],
    "insurance-carrier": [
      "Insurance carriers",
      [
        "Loss reserves and actuarial reports",
        "loss reserve analysis",
        "actuarial opinion",
        "loss triangles",
      ],
      [
        "Reinsurance treaties and recoverables",
        "reinsurance treaties",
        "reinsurance recoverables",
      ],
    ],
    "insurance-broker": [
      "Insurance brokerage",
      [
        "Carrier appointments and commission schedules",
        "carrier appointment",
        "producer commission schedule",
      ],
      [
        "Book of business and retention",
        "brokerage book of business",
        "policy renewal retention",
      ],
    ],
    "wealth-management": [
      "Investment and wealth management",
      [
        "Assets under management and net flows",
        "aum by strategy",
        "assets under management",
        "net flows report",
      ],
      [
        "Advisory agreements and fee schedules",
        "investment advisory agreement",
        "advisory fee schedule",
      ],
    ],
    payments: [
      "Payments and fintech infrastructure",
      [
        "Processing, chargeback, and fraud metrics",
        "payment processing volume",
        "chargeback report",
        "fraud loss report",
      ],
      [
        "Processor and sponsor-bank agreements",
        "processor agreement",
        "sponsor bank agreement",
      ],
    ],
    "consumer-lending": [
      "Consumer lending",
      [
        "Origination cohorts and credit losses",
        "origination vintage",
        "credit loss vintage",
        "consumer loan tape",
      ],
      [
        "Servicing and collection arrangements",
        "loan servicing agreement",
        "collections policy",
      ],
    ],
  },
  Healthcare: {
    hospitals: [
      "Hospitals and acute care",
      [
        "Facility accreditation and licensure",
        "hospital accreditation",
        "hospital facility license",
      ],
      [
        "Payer contracts and case-mix reports",
        "hospital payer contracts",
        "case mix index",
      ],
    ],
    "physician-practice": [
      "Physician practices",
      [
        "Provider credentialing and rosters",
        "provider credentialing",
        "physician roster",
      ],
      [
        "Practice productivity and payer mix",
        "provider productivity",
        "practice payer mix",
      ],
    ],
    dental: [
      "Dental practices",
      [
        "Provider permits and dental licenses",
        "dental licenses",
        "dental practice permit",
      ],
      [
        "Procedure volumes and practice production",
        "dental production report",
        "dental procedure volumes",
      ],
    ],
    "behavioral-health": [
      "Behavioral health",
      [
        "Program licensure and accreditation",
        "behavioral health license",
        "treatment program accreditation",
      ],
      [
        "Program census and payer authorizations",
        "program census",
        "payer authorization report",
      ],
    ],
    biotech: [
      "Biotechnology",
      [
        "Clinical development milestones",
        "clinical development plan",
        "trial status report",
      ],
      [
        "Technology and university license rights",
        "university license agreement",
        "biotech collaboration agreement",
      ],
    ],
    "medical-devices": [
      "Medical devices",
      [
        "Device clearances and market authorizations",
        "510 k clearance",
        "device market authorization",
        "ce certificate",
      ],
      [
        "Quality system and post-market records",
        "iso 13485",
        "post market surveillance",
        "device complaint log",
      ],
    ],
    pharmaceuticals: [
      "Pharmaceuticals",
      [
        "Product approvals and exclusivity",
        "drug approvals",
        "market exclusivity schedule",
      ],
      [
        "Manufacturing quality and supply records",
        "pharma supply agreement",
        "gmp inspection report",
      ],
    ],
    laboratories: [
      "Diagnostic laboratories",
      [
        "Lab certification and test accreditation",
        "clia certificate",
        "cap accreditation",
      ],
      [
        "Test menu, volumes, and reference lab agreements",
        "laboratory test menu",
        "reference lab agreement",
        "diagnostic volume report",
      ],
    ],
  },
  "Industrials and materials": {
    aerospace: [
      "Aerospace suppliers",
      [
        "Program backlog and aircraft platform exposure",
        "aircraft platform revenue",
        "aerospace program backlog",
      ],
      [
        "Aerospace quality and approvals",
        "as9100 certificate",
        "nadcap accreditation",
        "approved supplier status",
      ],
    ],
    automotive: [
      "Automotive suppliers",
      [
        "OEM nominations and program schedules",
        "oem nomination",
        "vehicle program schedule",
      ],
      [
        "Production approvals and quality records",
        "ppap approval",
        "iatf 16949",
        "automotive warranty claims",
      ],
    ],
    "industrial-equipment": [
      "Industrial equipment",
      [
        "Equipment orders and manufacturing capacity",
        "equipment order backlog",
        "plant capacity report",
      ],
      [
        "Service, parts, and warranty exposure",
        "spare parts revenue",
        "equipment warranty claims",
      ],
    ],
    "contract-electronics": [
      "Contract electronics manufacturing",
      [
        "Customer programs and component exposure",
        "electronics program mix",
        "component sourcing report",
      ],
      [
        "Assembly quality and line utilization",
        "smt line utilization",
        "ipc certification",
      ],
    ],
    chemicals: [
      "Chemicals",
      [
        "Chemical safety and regulatory records",
        "safety data sheet",
        "reach registration",
        "chemical inventory",
      ],
      [
        "Plant integrity and feedstock agreements",
        "process safety audit",
        "feedstock supply agreement",
      ],
    ],
    packaging: [
      "Packaging",
      [
        "Packaging SKU margins and capacity",
        "packaging sku margin",
        "converting line capacity",
      ],
      [
        "Material supply and food-contact compliance",
        "packaging substrate agreement",
        "food contact declaration",
      ],
    ],
    plastics: [
      "Plastics manufacturing",
      [
        "Tooling and mold ownership",
        "mold ownership register",
        "tooling agreements",
      ],
      [
        "Resin contracts and conversion economics",
        "resin supply agreement",
        "resin price pass through",
      ],
    ],
    "building-materials": [
      "Building materials",
      [
        "Quarry, plant, and supply rights",
        "quarry rights",
        "aggregates supply agreement",
      ],
      [
        "Product approvals and distributor terms",
        "building product certification",
        "materials distributor agreement",
      ],
    ],
  },
  "Energy and infrastructure": {
    renewables: [
      "Renewable energy",
      [
        "Power offtake agreements",
        "power purchase agreement",
        "renewable offtake agreement",
      ],
      [
        "Interconnection and project permits",
        "interconnection study",
        "renewable project permits",
        "grid connection agreement",
      ],
    ],
    "oil-gas": [
      "Oil and gas producers",
      [
        "Reserves and production reports",
        "reserves report",
        "well production data",
      ],
      [
        "Lease and working-interest schedules",
        "oil and gas leases",
        "working interest schedule",
        "net revenue interest",
      ],
    ],
    oilfield: [
      "Oilfield services",
      [
        "Fleet and equipment utilization",
        "rig utilization",
        "oilfield fleet condition",
      ],
      [
        "Customer service and rate contracts",
        "oilfield service contracts",
        "day rate schedule",
      ],
    ],
    utilities: [
      "Regulated utilities",
      [
        "Tariffs and regulatory proceedings",
        "utility tariff",
        "rate case filings",
      ],
      [
        "Asset condition and capital investment",
        "utility capital plan",
        "grid asset register",
      ],
    ],
    mining: [
      "Mining and mineral operations",
      [
        "Mineral rights and resource reports",
        "mineral rights register",
        "mineral resource estimate",
      ],
      [
        "Mine permits and closure obligations",
        "mine permits",
        "mine closure plan",
        "reclamation bonds",
      ],
    ],
    waste: [
      "Waste and recycling",
      [
        "Facility permits and environmental monitoring",
        "waste facility permits",
        "landfill monitoring report",
      ],
      [
        "Collection contracts and diversion volumes",
        "waste collection contracts",
        "recycling diversion report",
      ],
    ],
  },
  "Consumer and food": {
    ecommerce: [
      "E-commerce",
      [
        "Channel performance and customer acquisition",
        "channel sales report",
        "customer acquisition cost",
        "marketplace performance",
      ],
      [
        "Fulfillment and returns economics",
        "fulfillment cost report",
        "returns analysis",
      ],
    ],
    retail: [
      "Specialty retail",
      [
        "Store performance and leases",
        "store level p and l",
        "same store sales",
        "retail lease schedule",
      ],
      [
        "Inventory and markdown analysis",
        "inventory aging",
        "markdown analysis",
      ],
    ],
    groceries: [
      "Grocery retail",
      [
        "Category margin and supplier terms",
        "grocery category margin",
        "grocery supplier rebates",
      ],
      [
        "Perishables shrink and cold-chain controls",
        "perishables shrink",
        "cold chain audit",
      ],
    ],
    "food-manufacturing": [
      "Food manufacturing",
      [
        "Food safety and traceability",
        "haccp plan",
        "food safety audit",
        "lot traceability",
      ],
      [
        "Product specifications and recall records",
        "food specifications",
        "food recall log",
      ],
    ],
    restaurants: [
      "Restaurants",
      [
        "Unit-level sales and economics",
        "restaurant unit economics",
        "restaurant store p and l",
      ],
      [
        "Food service permits and leases",
        "food service permits",
        "restaurant lease schedule",
      ],
    ],
    franchising: [
      "Franchising",
      [
        "Franchise disclosure and agreements",
        "franchise disclosure document",
        "franchise agreements",
      ],
      [
        "Unit roster and royalties",
        "franchise unit roster",
        "royalty collections",
      ],
    ],
    apparel: [
      "Apparel and footwear",
      [
        "Factory sourcing and quality audits",
        "apparel factory audit",
        "supplier sourcing matrix",
      ],
      [
        "Seasonal sell-through and purchase commitments",
        "seasonal sell through",
        "apparel purchase commitments",
      ],
    ],
    cpg: [
      "Consumer packaged goods",
      [
        "SKU profitability and trade spend",
        "cpg sku profitability",
        "trade spend report",
      ],
      [
        "Retail listings and co-manufacturing",
        "retail listing agreements",
        "co manufacturing agreement",
      ],
    ],
  },
  "Real estate and construction": {
    "commercial-real-estate": [
      "Commercial real estate",
      [
        "Tenant rent roll and lease expiries",
        "commercial rent roll",
        "tenant lease abstracts",
        "lease expiry schedule",
      ],
      [
        "Property operating and capital history",
        "net operating income",
        "property capital expenditures",
      ],
    ],
    multifamily: [
      "Multifamily housing",
      [
        "Unit occupancy and rent rolls",
        "unit rent roll",
        "multifamily occupancy",
      ],
      [
        "Unit make-ready and maintenance performance",
        "unit turnover report",
        "make ready schedule",
      ],
    ],
    hospitality: [
      "Hotels and resorts",
      [
        "Hotel occupancy, rates, and operating results",
        "hotel operating statement",
        "revpar report",
        "hotel occupancy report",
      ],
      [
        "Management and franchise contracts",
        "hotel management agreement",
        "hotel franchise agreement",
      ],
    ],
    construction: [
      "Construction and engineering",
      [
        "Work-in-progress and contract backlog",
        "work in progress schedule",
        "construction backlog",
        "wip report",
      ],
      [
        "Bonding capacity and project claims",
        "bonding capacity",
        "construction claims register",
        "surety program",
      ],
    ],
    "self-storage": [
      "Self-storage",
      [
        "Unit mix, rate, and occupancy",
        "storage unit mix",
        "self storage occupancy",
      ],
      [
        "Lien enforcement and tenant terms",
        "storage lien policy",
        "storage lease terms",
      ],
    ],
    "senior-living": [
      "Senior living",
      [
        "Facility licensure and survey findings",
        "senior living licensure",
        "care facility survey",
      ],
      [
        "Resident census and occupancy",
        "resident census",
        "assisted living occupancy",
      ],
    ],
  },
  "Transport and business services": {
    logistics: [
      "Third-party logistics",
      [
        "Warehouse capacity and client SLAs",
        "warehouse utilization",
        "logistics service levels",
      ],
      [
        "Inventory accuracy and fulfillment metrics",
        "inventory accuracy",
        "fulfillment sla report",
      ],
    ],
    trucking: [
      "Trucking and fleet operators",
      [
        "Fleet and maintenance inventory",
        "truck fleet register",
        "fleet maintenance log",
      ],
      [
        "Carrier authority and safety record",
        "motor carrier authority",
        "carrier safety rating",
      ],
    ],
    "aviation-leasing": [
      "Aircraft and equipment leasing",
      [
        "Aircraft lease and maintenance reserves",
        "aircraft lease schedule",
        "maintenance reserve schedule",
      ],
      [
        "Technical records and return conditions",
        "aircraft technical records",
        "lease return conditions",
      ],
    ],
    staffing: [
      "Staffing and recruiting",
      [
        "Placement volumes and bill/pay spreads",
        "placement volumes",
        "bill pay spread",
      ],
      [
        "Worker classification and client terms",
        "staffing client agreements",
        "worker classification audit",
      ],
    ],
    "professional-services": [
      "Professional services",
      [
        "Engagement pipeline and utilization",
        "engagement backlog",
        "billable utilization",
        "utilization report",
      ],
      [
        "Partner economics and client engagements",
        "partner compensation schedule",
        "client engagement letters",
      ],
    ],
    education: [
      "Education and training",
      [
        "Enrollment and retention",
        "student enrollment",
        "student retention report",
      ],
      [
        "Program approvals and accreditation",
        "education program approvals",
        "school accreditation",
      ],
    ],
    media: [
      "Media and entertainment",
      [
        "Rights and territory windows",
        "media rights register",
        "distribution windows",
        "territory rights",
      ],
      [
        "Royalties and participation schedules",
        "royalty statements",
        "participation schedule",
      ],
    ],
  },
} satisfies Record<string, Record<string, Preset>>;

export const READINESS_TEMPLATES = [
  { id: "general", name: "General M&A", family: null, rules: [] as Rule[] },
  ...Object.entries(INDUSTRY_PRESETS).flatMap(([family, presets]) =>
    Object.entries<Preset>(presets).map(([id, [name, ...rules]]) => ({
      id,
      name,
      family,
      rules,
    })),
  ),
];

export function createReadinessChecklist(
  sector: string,
): ReadinessChecklist | undefined {
  const template = READINESS_TEMPLATES.find(({ id }) => id === sector);
  if (!template) return undefined;

  const core: ReadinessItem[] = CORE_RULES.map(
    ([section, id, title, ...phrases]) => ({
      id: `core:${id}`,
      title,
      section,
      phrases,
      requirement: "required",
    }),
  );
  const sectorItems: ReadinessItem[] = template.rules.map(
    ([title, ...phrases], index) => ({
      id: `${sector}:${index + 1}`,
      title,
      section: "Industry",
      phrases,
      requirement: "required",
    }),
  );

  return { sector, items: [...core, ...sectorItems] };
}
