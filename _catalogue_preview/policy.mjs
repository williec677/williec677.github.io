export const SCHEMA_VERSION = 1;
export const PROPOSED_PRICE_FRESHNESS_DAYS = 30;
export const PROPOSED_SEED_LIMITS = Object.freeze({ Rolex: 250, Omega: 250, Casio: 60 });
export const PROPOSED_AMBIGUOUS_CHOICE_LIMIT = 5;

export const previewPolicy = Object.freeze({
  proposedReference6239: 'seed_after_approval',
  proposedHistoricalReferences: ['116610LV', '16610LV'],
  proposedHistoricalAliasesActive: false,
  proposedHeldHistoricalReferences: ['116610LV', '6239'],
  ambiguousHistoricalQueries: 'choices',
  proposedReviewerRoles: null,
  proposedPriceApproval: null,
  proposedDesignReview: null,
  proposedSharedPreview: false,
  proposedShowNeedsCheck: false,
  proposedAcceptAutomatedRead: true,
  proposedAllBrandsWhenWithinBudget: true,
  proposedStartOver: true,
  proposedFollowUpBatches: [
    ['Tudor', 'Hamilton', 'Seiko', 'Grand Seiko', 'Cartier'],
    ['Citizen', 'Tissot', 'TAG Heuer', 'Longines', 'Jaeger-LeCoultre', 'Mido'],
    ['Christopher Ward', 'Bulova', 'Mermont', 'Direnzo', 'Lorier', 'Baltic', 'Yema', 'Squale', 'Nomos', 'Oris', 'Orient', 'Timex', 'Zenith', 'IWC']
  ]
});
