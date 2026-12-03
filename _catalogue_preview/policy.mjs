export const SCHEMA_VERSION = 1;
export const PROPOSED_PRICE_FRESHNESS_DAYS = 30;

export const previewPolicy = Object.freeze({
  seedLimit: null,
  ambiguousHistoricalQueries: null,
  reviewerRoles: null,
  designReview: null,
  sharedPreview: false,
  priceDisplay: false
});
