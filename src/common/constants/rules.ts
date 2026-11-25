export const RULES = {
  phoneRegex: /^0[79]\d{8}$/,
  minFarmerNameLength: 3,
  defaultMaxFarmSizeHa: 50,

  ageGroups: ['18-25', '26-35', '36-45', '46-55', '56-65', '65+'],
  educationLevels: ['None', 'Primary', 'Secondary', 'Tertiary'],
  landTenures: ['Owner', 'Tenant', 'Sharecropper', 'Other'],
  genders: ['Male', 'Female'],

  fertilizerTypes: ['NPS', 'NPSB', 'UREA', 'DAP', 'NPK_ZN', 'OTHER'],
  seasons: ['Meher', 'Belg', 'Irrigation'],


  anomalyThresholdPct: 30,
  bulkApprovalMax: 100,

  reconciliationTolerancePct: 1,

  defaultQuotaWeights: { historical: 60, soilIndex: 25, arrearsPenalty: 15 },
  minRegionSharePct: 0.5,
  maxRegionSharePct: 50,
  productSplit: { NPSB: 0.58, UREA: 0.38, OTHER: 0.04 },

  adjustmentJustificationTypes: [
    'CONFLICT_SECURITY', 'POPULATION_DISPLACEMENT', 'NEW_IRRIGATION', 'NEW_IRRIGATION_SCHEME', 'CROP_PATTERN_CHANGE', 'PEST_DISEASE_OUTBREAK',
    'MARKET_ACCESS_CHANGE', 'INFRASTRUCTURE_IMPROVEMENT', 'NATURAL_DISASTER', 'ACREAGE_EXPANSION', 'SOIL_ACIDITY_RESPONSE', 'OTHER'
  ],

  amendmentTypes: [
    'QUANTITY_REDUCTION', 'QUANTITY_INCREASE', 'FERTILIZER_TYPE_CHANGE', 'DELIVERY_WINDOW_CHANGE', 'RECIPIENT_CHANGE',
    'QUALITY_CORRECTION', 'ADMINISTRATIVE_CORRECTION', 'EMERGENCY_ADJUSTMENT'
  ],
  amendmentEscalationPct: 10,

  demandDocumentSigningOrder: [
    { step: 1, role: 'FTWG', title: 'FTWG Chair' },
    { step: 2, role: 'ATI', title: 'ATI Director General' },
    { step: 3, role: 'MOA', title: 'MoA State Minister' }
  ],

  alertSeverities: ['CRITICAL_RED', 'HIGH_ORANGE', 'MEDIUM_YELLOW', 'LOW_BLUE'],
  alertSlaHours: { CRITICAL_RED: 4, HIGH_ORANGE: 24, MEDIUM_YELLOW: 168, LOW_BLUE: 720 } as Record<string, number>,

  warehouseCapacityAlertPct: 80,

  documentTypes: ['PHOTO', 'NATIONAL_ID_FRONT', 'NATIONAL_ID_BACK', 'LAND_CERTIFICATE', 'KEBELE_ID', 'OTHER', 'EVIDENCE'],
  uploadMimeTypes: ['image/jpeg', 'image/png', 'application/pdf']
};

export type AlertSeverity = 'CRITICAL_RED' | 'HIGH_ORANGE' | 'MEDIUM_YELLOW' | 'LOW_BLUE';
