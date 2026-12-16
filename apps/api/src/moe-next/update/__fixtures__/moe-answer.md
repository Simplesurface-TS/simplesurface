Here is what the sources say about suppliers, plus one correction to the market size figures already in your document.

## Part 2 — Supplier landscape and sourcing options

Suppliers of inference capacity fall into four groups, and most buyers end up using two or three of them. Hyperscale clouds sell managed inference with per-token pricing and committed-spend discounts. Neocloud and GPU rental providers rent accelerators by the hour or month at lower list prices. Model developers sell access to their own models through an API. Colocation and hardware vendors sell the facilities and machines for buyers who run their own.

The neocloud group is the most crowded and the least settled. The market overview counts about 60 providers with more than 1,000 accelerators each, and the ten largest hold roughly 70% of rented capacity [[1]](https://cloudwatch.example.com/neocloud-overview/?utm_source=moe). Median contract length is 18 months, and 4 in 10 offer a price-reset clause tied to a published index. The same provider list shows a wide spread in reliability: the best report 99.95% availability and the weakest under 99%, so a buyer should ask for the figure by region and by contract, not for the company average.

Rental prices give a second way to compare suppliers. A public price index of rented accelerators put the median hourly price of a current-generation GPU at $2.35 in the third quarter of 2026, down 31% from a year earlier, with a spread of $1.40 to $4.10 between the cheapest and dearest providers [[3]](https://exa.ai/library/gpu-rental-price-index). A spread of nearly 3 to 1 for the same hardware is the clearest sign that collecting several quotes pays.

Four criteria separate suppliers in practice: price for the tier needed, capacity that is contractually reserved rather than best-effort, the region where the capacity physically sits, and the cost of leaving. Buyers who weighted the cost of leaving heavily chose shorter terms and accepted a price about 8% higher in return for the right to move workloads.

### Revised 1.1 Market size and growth

A newer quarterly update lowers the 2027 estimate. Global inference compute spend is now put at $44.9B in 2027, not the $48.2B in the annual edition, because large buyers delayed some on-premises purchases into 2028 [[2]](https://marketdata.example.org/inference-spend-update-q3-2026). The 2026 estimate of $38.4B is unchanged, and the 2031 estimate of $112.7B is unchanged. Neocloud spending is also unchanged at $6.9B in 2026, which the market overview supports [[1]](https://cloudwatch.example.com/neocloud-overview/?utm_source=moe).

I can go further into contract structures for Part 2 if that is useful. Tell me which suppliers you want compared.

Sources

1. [Neocloud Market Overview](https://cloudwatch.example.com/neocloud-overview/?utm_source=moe)
2. [Quarterly Inference Spend Update, Q3 2026](https://marketdata.example.org/inference-spend-update-q3-2026)
3. [GPU Rental Price Index (Exa library)](https://exa.ai/library/gpu-rental-price-index)
