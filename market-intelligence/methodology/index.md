---
layout: default
title: How we verify watch prices
permalink: /market-intelligence/methodology/
---

# How we verify watch prices

**Retail** is the official US price on the brand website. One published price can tell you the MSRP. It cannot establish a market median.

**Asking** is what a dealer wants for the watch. We use public listings from Bob's Watches, The 1916 Company, Bezel and Jomashop.

**Sold** is what a completed auction recorded at Phillips, Sotheby's, Christie's or Heritage.{% if site.data.market.auctions.size == 0 %} No completed auction sales are published yet.{% endif %} We show whether the amount includes the buyer premium, the fee paid to the auction house. We keep results with different fee terms separate.

All amounts are in US dollars. We never combine these three prices. We exclude WatchCharts, Chrono24 and eBay averages.

## Which watches qualify?

We check brand, full reference, product code, metal, dial, case size, bezel and bracelet. We separate unworn watches, full sets, watches alone and unknown condition. We exclude custom or aftermarket watches, replicas, parts, empty boxes and mismatched two tone models.

## How to read the numbers

We count each listing or lot once. We remove observations older than 90 days and reject market prices below 45% of official retail. We check how far prices fall from the middle using the median absolute deviation and the spread of the middle half of prices. Extreme values stay out of the range and median.

Three or four comparisons give Low confidence, five to nine give Medium and ten or more give High. With fewer than three we offer an exact search instead of a median. Search results are unverified.

We flag weekly moves over 10% and call for review above 25%. When a source fails we mark it stale and exclude its prices until it recovers.

[Report a bad price](https://www.facebook.com/MrTicTocTalk) with the reference and source link. [Return to Market Intelligence](/market-intelligence/).
