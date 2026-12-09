---
layout: page
title: Watch shops I use and recommend
permalink: /shop/
description: "The watch shops, strap makers and tools MrTicTocTalk links to, grouped by what you are looking for. Some links earn a commission."
affiliate: true
---
<p class="disclosure">#ad Links on this page are affiliate links. If you buy through them or use a code, MrTicTocTalk earns a commission at no extra cost to you. As an Amazon Associate I earn from qualifying purchases. As an eBay Partner, I may be compensated if you make a purchase through eBay links. <a href="{{ '/affiliate-disclosure/' | relative_url }}">Details</a>.</p>

Opinions are mine and no shop reviews anything before it runs. If a shop is junk, it does not get listed. Prices change and any price you see here is the seller's price, not mine, so check the seller's page before you buy.

{%- assign groups = "watches|preowned|straps|accessories" | split: "|" -%}
{%- assign group_titles = "Watches|Pre owned and marketplaces|Straps and size help|Protection, tools and kits" | split: "|" -%}

{% for g in groups %}
{%- assign title = group_titles[forloop.index0] -%}
{%- capture cards -%}
{%- for s in site.data.partner_shops -%}{%- if s.group == g -%}{% include partner-card.html shop=s %}{%- endif -%}{%- endfor -%}
{%- if g == "preowned" -%}
<li class="partner-card"><a class="button partner-card-link" href="{{ '/watch-search/' | relative_url }}">Find a Watch search</a><span class="partner-card-blurb">Search live pre owned listings, with eBay results where available.</span></li>
{%- endif -%}
{%- if g == "preowned" -%}
<li class="partner-card">{% include aff.html network="ebay" url="https://www.ebay.com/sch/i.html?_nkw=vintage+seiko+automatic+watch" text="Vintage Seiko on eBay" class="button partner-card-link" customid="shop" %}<span class="partner-card-blurb">Browse vintage automatics from Seiko.</span><span class="partner-card-ad">Affiliate link</span></li>
<li class="partner-card">{% include aff.html network="ebay" url="https://www.ebay.com/sch/i.html?_nkw=rolex+watch&LH_ItemCondition=3000" text="Pre owned Rolex on eBay" class="button partner-card-link" customid="shop" %}<span class="partner-card-blurb">Used Rolex listings. Read the buyer's guides first.</span><span class="partner-card-ad">Affiliate link</span></li>
{%- endif -%}
{%- if g == "accessories" -%}
<li class="partner-card">{% include aff.html network="amazon" url="https://www.amazon.com/s?k=barton+spring+bar+tool" text="Spring bar tools on Amazon" class="button partner-card-link" %}<span class="partner-card-blurb">Change straps yourself.</span><span class="partner-card-ad">Affiliate link</span></li>
<li class="partner-card">{% include aff.html network="amazon" url="https://www.amazon.com/s?k=barton+watch+roll" text="Watch rolls and travel cases on Amazon" class="button partner-card-link" %}<span class="partner-card-blurb">Carry a watch or three.</span><span class="partner-card-ad">Affiliate link</span></li>
{%- endif -%}
{%- if g == "straps" -%}
<li class="partner-card">{% include aff.html network="amazon" url="https://www.amazon.com/s?k=barton+quick+release+watch+band" text="Quick release straps on Amazon" class="button partner-card-link" %}<span class="partner-card-blurb">Swap in seconds, no tools.</span><span class="partner-card-ad">Affiliate link</span></li>
<li class="partner-card"><a class="button partner-card-link" href="{{ '/strap-finder/' | relative_url }}">Watch Strap Finder</a><span class="partner-card-blurb">Pick your watch, get the right lug width and strap styles.</span></li>
<li class="partner-card"><a class="button partner-card-link" href="{{ '/best-affordable-watch-straps/' | relative_url }}">Best affordable watch straps</a><span class="partner-card-blurb">Nine upgrades and how to pick the size.</span></li>
{%- endif -%}
{%- endcapture -%}
{%- assign trimmed = cards | strip -%}
{%- if trimmed != "" %}
## {{ title }}

<ul class="partner-cards">
{{ cards }}
</ul>
{%- endif %}
{% endfor %}

## Start with a guide

* [Watch gifts under $500 USD]({{ '/watch-gifts-under-500/' | relative_url }})
* [Tissot PRX Powermatic 80 buyer's guide]({{ '/tissot-prx-powermatic-80-buyers-guide/' | relative_url }})
* [Hamilton Khaki Field buyer's guide]({{ '/hamilton-khaki-field-buyers-guide/' | relative_url }})
* [Rolex GMT Master II 16710 buyer's guide]({{ '/rolex-gmt-master-ii-16710-buyers-guide/' | relative_url }})
