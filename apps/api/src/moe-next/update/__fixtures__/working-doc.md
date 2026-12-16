# Sourcing Market Intelligence Report for Inference (AI) 2027–2031

> Synthetic test fixture for the smart-update walk. Every figure, company description and source in this document is illustrative and made up. It is not real data. The source links use reserved example domains and do not open real pages.

This working document builds the market picture a sourcing team needs before it buys inference capacity for the 2027–2031 planning window. Inference is the work a trained model does when it answers a request, as opposed to training, where the model is built. For most enterprises it is now the larger and faster growing line item, and it is the one a procurement team can actually negotiate.

The report is being written in parts. Part 1 sets out the demand, supply and price picture and is written. Part 2 turns that picture into sourcing options and is still to come. Figures are in nominal US dollars unless a table says otherwise, and calendar years are used throughout.

**Contents**

- Part 1 — Demand, supply and price (written)
  - 1.1 Market size and growth
  - 1.2 Demand drivers
  - 1.3 Unit costs and pricing
  - 1.4 Supply constraints
- Part 2 — Supplier landscape and sourcing options (not yet written)
  - 2.1 Supplier map
  - 2.2 Selection criteria
  - 2.3 Contract structures
  - 2.4 Risks and mitigations

## Part 1 — Demand, supply and price

Part 1 answers four questions in order. How large is the market for inference compute and how fast is it growing? What is driving the demand? What does a unit of inference cost and how is that changing? And what limits how much capacity can be brought online? The answers feed the sourcing options in Part 2, because a buyer's leverage depends on whether capacity is scarce or plentiful and whether prices are falling or holding.

### 1.1 Market size and growth

Global spending on AI inference compute reached an estimated $29.8B in 2025 and is expected to be $38.4B in 2026 [[1]](https://marketdata.example.org/inference-spend-tracker-2026). That figure counts what customers pay for running trained models in production: hyperscale cloud services, rented GPU capacity from specialist providers, and the cost of owned hardware that enterprises run in their own facilities. It leaves out the cost of training models, the cost of building the applications on top, and the staff who run them.

On the baseline used in this report, spending reaches $48.2B in 2027 and $112.7B in 2031, a compound annual growth rate of about 24% from 2026 [[1]](https://marketdata.example.org/inference-spend-tracker-2026). Over the narrower 2027–2031 planning window, which is the one that matters for a sourcing plan signed in 2027, the rate is about 23.7% a year. Growth is strong in every year of the forecast but slows slightly as the base gets larger: the market adds $9.8B in 2026 and $15.0B in 2031.

Table 1 breaks the total into three buying channels. The split is the most useful part of the picture for a sourcing team, because the three channels have very different commercial terms.

Table 1. Global inference compute spend by channel, 2024–2031 (USD billions)

| Year | Hyperscale cloud | Neocloud and GPU rental | Enterprise on-premises | Total |
| ---- | ---------------- | ----------------------- | ---------------------- | ----- |
| 2024 | 12.4             | 2.6                     | 6.3                    | 21.3  |
| 2025 | 17.1             | 4.2                     | 8.5                    | 29.8  |
| 2026 | 21.5             | 6.9                     | 10.0                   | 38.4  |
| 2027 | 26.3             | 10.2                    | 11.7                   | 48.2  |
| 2028 | 31.8             | 14.6                    | 13.7                   | 60.1  |
| 2029 | 38.0             | 20.0                    | 16.5                   | 74.5  |
| 2030 | 45.2             | 27.1                    | 19.3                   | 91.6  |
| 2031 | 53.4             | 37.0                    | 22.3                   | 112.7 |

Hyperscale cloud is the largest channel throughout, at $21.5B in 2026 and $53.4B in 2031. Its share of the total falls from 58% in 2024 to 47% in 2031, not because it shrinks but because the other channels grow faster. The hyperscalers sell inference as a managed service with per-token pricing, committed-spend discounts and service guarantees, and for most enterprises this is the default way to buy [[3]](https://research.example.com/hyperscaler-capex-2026).

Neocloud and GPU rental is the fastest growing channel. These are specialist providers that rent accelerators by the hour or the month, usually at lower list prices than the hyperscalers and with fewer bundled services. Their spend grows from $6.9B in 2026 to $37.0B in 2031, an annual rate of about 40%, and their share of the market rises from 18% to 33% over the same years [[9]](https://cloudwatch.example.com/neocloud-overview). For a sourcing team this is the channel where negotiation has the most effect, because the providers are competing for volume and many will agree to reserved-capacity terms that the hyperscalers reserve for much larger customers.

Enterprise on-premises spending grows more slowly, from $10.0B in 2026 to $22.3B in 2031, about 17% a year, and its share falls from 26% to 20%. The buyers in this channel are mostly organisations with data residency or confidentiality obligations that rule out a public cloud, and organisations whose workload is steady enough that owning the hardware is cheaper than renting it. Interviews with enterprise buyers suggest the break-even point sits at roughly 55% to 65% sustained utilisation of the accelerators, below which renting wins [[11]](https://interviews.example.net/buyers-q2-2026).

The regional picture is as important as the channel picture, because a buyer's options depend on where its workloads can run. North America accounts for about 52% of 2026 spend, Western Europe for 17%, and the Asia-Pacific region for 24%, with the remaining 7% spread across the Middle East, Latin America and Africa [[1]](https://marketdata.example.org/inference-spend-tracker-2026). The Asia-Pacific share is expected to reach 29% by 2031 as large domestic providers expand, while North America falls to 47%. For a multinational buyer the practical point is that the cheapest capacity and the most capacity are not in the same place. Capacity in North America is the most plentiful, but it is also where the largest buyers are competing, and capacity in the Middle East and parts of Asia is newer and often cheaper because the power was secured earlier and at lower cost.

The tracker also splits spending by the kind of model being served, and the split shows where the money goes. Frontier models, the largest and most capable, account for 38% of 2026 spend, mid-tier models for 41% and small open models for 21%. By 2031 the frontier share falls to 29% and the small-model share rises to 33%, as buyers learn which tasks do not need the most capable model and route them to cheaper ones. A sourcing team should expect this to continue: the most useful single piece of work a buyer can do in 2027 is to find out which of its workloads genuinely need a frontier model and which do not, because the answer changes the quantity of capacity it should reserve in each tier by a factor of three or more.

The customer mix matters as well. In 2026, technology and software companies account for 34% of spend, financial services for 15%, retail and consumer goods for 11%, healthcare and life sciences for 9%, and the public sector for 6%, with the rest spread across other industries [[1]](https://marketdata.example.org/inference-spend-tracker-2026). The fastest growth over the window is expected in healthcare, public sector and manufacturing, where adoption starts from a low base. The technology sector remains the largest buyer but its share of the total falls to 27% by 2031. This broadening of the customer base is good news for the market as a whole, but it brings in buyers with strict compliance needs, and compliant capacity, the kind that meets sector rules on where data is stored and who can access it, is scarcer and carries a premium of 10% to 25% over general-purpose capacity.

Three features of the forecast are worth carrying into the sourcing options in Part 2.

First, the market is not close to saturation inside the planning window. Even in 2031 the cumulative spend of the next five years is far larger than the spend of the last five, and no channel shows a growth rate below 15% in any year. A buyer should plan for scarcity of attention from suppliers at the top end of the market and abundance at the bottom.

Second, the mix shifts toward channels with shorter commitments. Neocloud contracts commonly run from one to three years, against three to five years for hyperscaler committed-spend agreements and five to seven years for owned hardware. As the neocloud share doubles, the average commitment length in the market falls, and a buyer that insists on long terms will find it is paying for flexibility it does not use [[9]](https://cloudwatch.example.com/neocloud-overview).

Third, the forecast is sensitive to price. Unit prices are falling quickly, as section 1.3 shows, so the dollar figures above grow more slowly than the volume of inference being bought. Measured in tokens processed rather than dollars spent, the market grows by a factor of roughly 11 between 2026 and 2031, against a factor of 2.9 in dollars [[4]](https://pricing.example.org/model-price-archive). A buyer that anchors on a dollar budget will therefore receive far more capacity at the end of the window than at the start, and contracts written in dollars rather than capacity will quietly transfer that gain to the supplier.

The tracker publishes a low and a high scenario around the baseline, and the range is useful for sizing commitments. The low scenario assumes that efficiency gains arrive 18 months faster than expected and that adoption stalls at 68% of large enterprises; which reduces the 2031 total to $91.4B. The high scenario assumes agentic workloads reach 70% of volume and that prices fall more slowly, and it gives $138.2B in 2031 [[1]](https://marketdata.example.org/inference-spend-tracker-2026). The two scenarios are $21.3B below and $25.5B above the baseline in the final year, a spread of about 20% either side, which is narrow enough to plan around. A buyer sizing a three-year commitment from 2027 to 2029 can treat the low scenario as the floor of what it will need, since the scenarios diverge mostly in the later years: in 2029 the low case is $67.9B and the high case is $82.6B against a baseline of $74.5B.

Where the tracker's forecast differs from other published views, the gap is mostly in the treatment of on-premises spending and in the timing of the agentic shift. One widely read analyst note projects a 2031 total of $96B by treating enterprise owned hardware as a cost of capital and leaving it out of the inference line, which removes $22.3B from the 2031 total, partly offset by $5.6B of higher neocloud pricing assumptions, leaving it $16.7B below the baseline. Another projects $131B by assuming that the agentic share passes 65% by 2030. Neither disagreement is about the direction of the market. A buyer should read the three views as bounds on the same shape, and should ask any supplier quoting a market-size figure which of these conventions it is using.

There are four reasons to treat the headline numbers with care. The tracker's definition of the neocloud channel includes some providers that other analysts classify as hyperscalers, which moves roughly $1B to $2B between channels in each year without changing the total. The on-premises figure is an estimate built from accelerator shipments and assumed lifetimes, and is the least certain of the three. The forecast assumes no sharp change in export rules or in the supply of accelerators, a point taken up in section 1.4. And the series is nominal, so a buyer who wants to compare against a budget set in real terms should deflate it, at an assumed 2% a year, which lowers the 2031 figure to about $102B in 2026 dollars.

Taken together, section 1.1 supports a simple reading for a sourcing plan. The market will more than double over the window, the fastest growth is in the channel where a mid-sized buyer has the most leverage, and the dollar value of a contract signed early in the window will buy considerably more capacity if it is written in units of capacity than if it is written in dollars.

### 1.2 Demand drivers

The growth in section 1.1 comes from three sources: more organisations running AI in production, more work done per task, and a change in the kind of work being done. This section takes each in turn and ends with a short list of the risks to the demand forecast.

Table 2 gives three indicators on a common timeline.

Table 2. Inference demand indicators, 2024–2031

| Year | Enterprises with a production AI workload (%) | Average tokens per enterprise task (thousands) | Share of inference from agentic workloads (%) |
| ---- | --------------------------------------------- | ---------------------------------------------- | --------------------------------------------- |
| 2024 | 18                                            | 1.9                                            | 4                                             |
| 2025 | 29                                            | 3.4                                            | 9                                             |
| 2026 | 41                                            | 5.8                                            | 17                                            |
| 2027 | 53                                            | 9.6                                            | 27                                            |
| 2028 | 63                                            | 14.2                                           | 38                                            |
| 2029 | 71                                            | 19.0                                           | 47                                            |
| 2030 | 77                                            | 24.5                                           | 55                                            |
| 2031 | 81                                            | 30.0                                           | 61                                            |

The first driver is adoption. A survey of large enterprises in 2026 found that 41% had at least one AI workload running in production, up from 29% a year earlier and 18% in 2024 [[2]](https://surveys.example.net/enterprise-ai-adoption-2026). The survey defined production narrowly: a system used by staff or customers in the normal course of business, not a pilot or a proof of concept. On the baseline forecast the share reaches 53% in 2027 and 81% by 2031. The remaining 19% are mostly organisations in heavily regulated sectors and very small organisations for which the economics do not yet work.

Adoption matters to a sourcing team less as a count of customers than as a measure of how many organisations are about to become competing buyers. Each organisation that moves from pilot to production tends to move from buying a few thousand dollars of capacity a month to buying hundreds of thousands, and the supplier capacity it needs is drawn from the same pool a larger buyer is trying to reserve. The 12-point jump in adoption between 2025 and 2026 therefore tells a buyer more about the near-term tightness of the market than the headline growth in spend does.

The second driver is the work done per task. The average enterprise task consumed 1,900 tokens in 2024 and 5,800 in 2026, and the baseline reaches 30,000 by 2031 [[5]](https://papers.example.net/agentic-token-demand). Three things lengthen a task. Prompts carry more context, because retrieval systems attach the relevant documents to every request. Models are asked to reason before answering, which produces long internal output that the buyer pays for but never sees. And tasks are chained, so one user request becomes a sequence of model calls that each carry the results of the last.

The third driver, and the largest, is the shift to agentic workloads. An agent is a system that plans a task, calls tools, checks its own work and repeats until it is done, and a single agent run can involve dozens or hundreds of model calls. Agentic workloads accounted for 17% of inference volume in 2026 and are expected to reach 27% in 2027 and 61% in 2031 [[5]](https://papers.example.net/agentic-token-demand). The effect on demand is multiplicative, because the same user request that once cost one model call now costs many. Between 2026 and 2031 the share of volume from agents rises by 44 percentage points while the average tokens per task rise by a factor of five, and together these account for most of the eleven-fold increase in tokens processed described in section 1.1.

Agentic workloads also change the shape of demand in ways that matter for contracts. A conversational assistant has a daily rhythm that peaks in working hours and falls at night. An agent can run at any hour, and many are scheduled for the night because the work is not interactive. Buyers who have moved a large share of their workload to agents report that their peak-to-average ratio has fallen from about 3.5 to about 1.8, which makes reserved capacity much more attractive than it was when peaks were sharp and spare capacity was idle for most of the day [[11]](https://interviews.example.net/buyers-q2-2026).

The pattern of adoption differs by sector, and the differences explain a good deal of the spread in demand between buyers. In the survey, 62% of technology and software companies had a production AI workload in 2026, against 47% of financial services firms, 38% of retailers, 31% of healthcare organisations and 24% of public sector bodies [[2]](https://surveys.example.net/enterprise-ai-adoption-2026). The sectors that lag are not lagging for lack of interest. They are held back by data rules, by procurement cycles that take 12 to 18 months, and by a shortage of staff who can run these systems. As those obstacles ease, adoption in the slower sectors is expected to rise by 8 to 10 points a year, faster than in the sectors already ahead, which is why the aggregate figure keeps climbing even as the early adopters approach saturation.

The use cases that drive the volume are also changing. In 2024 the largest category was customer-facing chat and support, at about 31% of enterprise inference. By 2026 software development assistance had overtaken it at 27%, with document processing at 19%, internal search and question answering at 16%, and customer-facing chat at 14% [[5]](https://papers.example.net/agentic-token-demand). The coding and document categories are the heaviest consumers of tokens per task, since a coding agent reads and rewrites whole files and a document pipeline processes long contracts or filings. The mix is likely to move again as agents take over multi-step back-office work such as reconciliation, claims handling and compliance review, which have both high volumes and clear measures of success.

Buyers are also moving work between model tiers as their experience grows, and the survey asked about it directly. Among organisations that had been in production for more than a year, 58% had moved at least one workload from a frontier model to a mid-tier or small model in the previous twelve months, and 71% of those reported no measurable loss in quality for the task concerned [[2]](https://surveys.example.net/enterprise-ai-adoption-2026). This is the demand-side counterpart of the fall in unit prices that section 1.3 describes, and it is a reason to treat the dollar forecast in section 1.1 with some caution: demand measured in tokens is robust, but the dollars that follow depend on how much of it migrates to cheaper tiers.

There are four risks to the demand forecast that a sourcing plan should keep in view.

- Efficiency gains could reduce the compute needed per task faster than assumed. Techniques such as quantisation, speculative decoding and better batching have already cut the cost of serving a given model by roughly half since 2024, and the forecast assumes a further halving by 2029 [[10]](https://engineering.example.org/inference-efficiency-trends). A faster improvement would lower dollar spend without lowering the value delivered.
- Adoption could stall if early production deployments fail to show a return. Survey respondents who had run a workload for more than a year reported measurable savings in 63% of cases, which is a majority but not an overwhelming one [[2]](https://surveys.example.net/enterprise-ai-adoption-2026).
- Regulation could limit the use of AI in some sectors or require data to stay in particular regions, which would fragment demand and raise the cost of serving it.
- Agentic systems could prove less reliable than expected, which would keep humans in the loop and cap the number of model calls per task.

None of these risks changes the direction of the forecast. They change its slope, and the practical response is to avoid commitments sized to the top of the range. A buyer should size reserved capacity to the demand it is confident of, and cover the rest with on-demand purchases or short-term rentals.

A final point about demand is worth making because it is easy to miss. The indicators in Table 2 are averages, and the distribution behind them is wide. The top decile of enterprise users consumes more than half of the tokens, and the median organisation in production consumes a small fraction of the average. A buyer in the top decile is a customer suppliers compete for, with the leverage that implies, while a buyer in the middle of the distribution is a price taker and will do better by pooling demand through a broker, a consortium or a cloud marketplace.

### 1.3 Unit costs and pricing

Price is falling fast and unevenly. The blended price of a million tokens from a frontier model, averaging input and output, fell from $15.00 in 2024 to $6.20 in 2026, a drop of 59% in two years [[4]](https://pricing.example.org/model-price-archive). Mid-tier models fell from $3.00 to $1.10 over the same period, and small open models from $0.40 to $0.13.

Table 3 shows the series and the baseline projection to 2029. Beyond 2029 the archive's authors decline to project, and so does this report.

Table 3. Blended price per million tokens by model tier, 2024–2029 (USD)

| Year | Frontier model | Mid-tier model | Small open model | Frontier price index (2024 = 100) |
| ---- | -------------- | -------------- | ---------------- | --------------------------------- |
| 2024 | 15.00          | 3.00           | 0.400            | 100                               |
| 2025 | 9.50           | 1.80           | 0.220            | 63                                |
| 2026 | 6.20           | 1.10           | 0.130            | 41                                |
| 2027 | 4.30           | 0.72           | 0.090            | 29                                |
| 2028 | 3.10           | 0.50           | 0.065            | 21                                |
| 2029 | 2.30           | 0.36           | 0.048            | 15                                |

Three forces drive the fall. The first is hardware: each generation of accelerator delivers roughly 1.6 to 2 times the inference throughput of the last at a similar price per unit, and a new generation arrives about every 14 months. The second is software efficiency, covered in section 1.2, which compounds with the hardware gain. The third is competition. The number of providers offering a model of a given quality has roughly tripled since 2024, because open-weight models can be hosted by anyone with capacity, and open-weight hosting is where the sharpest price cuts have come [[4]](https://pricing.example.org/model-price-archive).

The fall in price is not uniform across the tiers. Frontier prices fall about 32% a year over the projection and small-model prices about 28%, but the absolute gap narrows much faster at the top: a frontier model costs $6.07 more than a small model per million tokens in 2026 and $2.25 more in 2029. A buyer whose workload can be served by a small model captures most of the available saving early, and the incentive to move work down the tiers weakens as the tiers converge. The sourcing question for the late part of the window is therefore less about which tier to use and more about which provider offers the best terms for the tier chosen.

List prices are not what buyers pay. Large buyers negotiate committed-spend discounts that the interviews put at 15% to 35% below list for a one-year commitment and 30% to 50% for a three-year commitment, with the larger discounts available only above about $5M a year of spend [[11]](https://interviews.example.net/buyers-q2-2026). Neocloud providers quote lower list prices but discount less, and the gap between the hyperscalers' negotiated price and the neoclouds' list price is therefore smaller than it looks. A buyer comparing channels should compare negotiated prices, which means collecting quotes rather than reading price pages.

The economics of hosting open-weight models deserve their own note, because they set the floor for the whole market. A provider that hosts a mid-sized open model on rented accelerators has a cost per million tokens that depends almost entirely on how busy the hardware is. At 80% utilisation the cost of serving a model of about 70 billion parameters is roughly $0.07 per million tokens on current-generation hardware, and at 30% utilisation it is roughly $0.19 [[10]](https://engineering.example.org/inference-efficiency-trends). The difference between a provider that fills its machines and one that does not is larger than the difference between any two hardware generations, and this is why the cheapest suppliers are not always the ones with the newest chips. For a buyer, utilisation is the hidden variable behind a quoted price: a supplier selling below its own cost to fill capacity cannot hold the price, and one pricing well above it is not yet under competitive pressure.

Buyers have also begun to split their requests by urgency, which opens a pricing option that did not exist two years ago. Batch processing, where a request can wait up to 24 hours for an answer, is typically offered at 40% to 50% below the interactive price, because the supplier can run it in the gaps between interactive traffic. In the interviews, buyers who had moved their non-interactive work to batch, such as overnight document processing, report that between 25% and 45% of their volume now goes through the batch route [[11]](https://interviews.example.net/buyers-q2-2026). Prompt caching, which charges a lower rate for context the supplier has already processed, is a second lever and can reduce the cost of retrieval-heavy workloads by 20% to 60% depending on how often the same context is reused.

Several cost elements sit outside the per-token price and are easy to omit from a comparison.

- Data transfer. Moving large volumes of data between a storage location and an inference service in a different region or provider carries a fee, and for retrieval-heavy workloads this can add 4% to 9% to the bill.
- Idle capacity. Reserved capacity that is not used is still paid for. At 70% average utilisation the effective price of reserved capacity is about 43% higher than its nominal price.
- Engineering time. Moving a workload between providers takes effort, and the more a workload depends on a provider's proprietary features, the larger the cost of leaving. This is the cost that makes lock-in real.
- Evaluation and monitoring. A buyer that switches models or providers needs to confirm that quality has not fallen, and the testing is a recurring cost.

A cost model that includes these elements gives a different ranking from one that compares price per token alone. In the interviews, buyers who had moved a steady workload to reserved capacity reported savings against on-demand pricing of 28% on average, but 3 of the 11 interviewed said utilisation had fallen below the level at which the saving disappeared [[11]](https://interviews.example.net/buyers-q2-2026).

Price risk runs in both directions, and a sourcing plan should take account of both. If prices fall as projected, a long fixed-price contract signed in 2027 will be above market by 2029, and the buyer will pay $0.72 per million tokens for a mid-tier model that the market sells for $0.36. If prices stop falling because supply is constrained, as section 1.4 describes, the same contract protects the buyer. The usual way to hold both outcomes is to combine a modest committed base with price-reset clauses that follow a published index, so that the buyer shares in the fall without losing the protection.

One last observation concerns the rate of change. A price series that falls by a third a year is hard to forecast, because small differences in the annual rate compound quickly. A projection of $0.36 for a mid-tier model in 2029 would be $0.43 at a 5-point slower rate of decline, and $0.30 at a 5-point faster one. The range is wide enough that the first-order sourcing decision should not depend on picking a single price path.

### 1.4 Supply constraints

Supply sets the limits on everything above. Whether the forecast spending is achievable depends on whether accelerators, memory, data centre space and power can be brought online fast enough, and each of them has a different lead time and a different set of bottlenecks.

Accelerator supply is the most visible constraint. Shipments of data-centre accelerators are expected to rise from about 6.1 million units in 2026 to 11.4 million in 2027, then to 21 million in 2029, with the advanced packaging step, not the chip fabrication itself, the main limit on output [[6]](https://supply.example.com/accelerator-outlook-2027). The supplier base is concentrated: the two largest suppliers account for roughly 85% of shipments, and each has stated that its capacity for the next two years is already sold. A buyer arriving without a reservation should expect delivery times of 6 to 9 months for owned hardware, against a few days to a few weeks for rented capacity.

High-bandwidth memory is the second constraint. Each accelerator needs a stack of memory chips bonded directly onto its package, and only three manufacturers make them in volume. The 2026 and 2027 output of the leading manufacturer is reported as fully allocated, and the supply note expects memory to remain the tightest component through 2028, with prices for the newest generation up 12% over the past year [[8]](https://components.example.net/hbm-supply-note). Memory matters especially for inference, which is more memory-bound than training: how many requests a single accelerator can serve at once depends on how much memory it has left after the model is loaded.

Power and data centre space are the third and slowest-moving constraint. A modern inference cluster draws 100 to 150 kilowatts per rack, several times what a conventional data centre was designed for, and facilities built for the older load cannot host it without new cooling and new electrical supply. The regional survey of power availability finds that the wait for a new grid connection of 50 megawatts or more is 24 to 48 months in the main markets in North America and Western Europe, against 12 to 24 months in parts of the Middle East and Asia [[7]](https://power.example.org/dc-power-availability). Providers with power already secured hold a durable advantage, and a buyer should ask where a supplier's capacity will physically be, not only how much it has.

The capital behind the build-out is a constraint in its own right, and the figures are large. The five largest cloud providers are expected to spend about $410B on data-centre equipment and facilities in 2026, of which roughly 60% is for AI, and the review of their disclosed plans suggests a combined $520B in 2027 [[3]](https://research.example.com/hyperscaler-capex-2026). Specialist providers finance their capacity differently, mostly with debt secured against the accelerators and against long-term customer contracts. That makes them sensitive to interest rates and to the resale value of the hardware, and it means a provider's balance sheet is part of the risk a buyer takes on. A provider that has borrowed heavily against a small number of customers can fail quickly if one of those customers leaves, and the buyer's service fails with it.

The geography of supply is also shifting. Several large new campuses, each with 500 megawatts or more of planned power, are under construction in the interior of North America, the Nordic countries and the Gulf, where land is cheap and power is available. Capacity at these sites starts to arrive in volume in 2028, and the survey of regional power availability expects them to add about 9 gigawatts of AI-capable capacity worldwide by 2030 [[7]](https://power.example.org/dc-power-availability). Latency matters less for much inference than people assume. An overnight batch job does not care where it runs, and even an interactive chat tolerates an extra 80 to 120 milliseconds without the user noticing. Buyers that can place suitable work in these remote regions are likely to find lower prices than those that insist on capacity near their offices.

Operational reliability is the last part of the supply picture and the hardest to measure from outside. Published availability figures for the large providers cluster between 99.9% and 99.99%, but those figures cover the service as a whole and say little about the capacity a particular customer is promised. In the interviews, 8 of 11 buyers had experienced at least one multi-hour interruption or throttling event in the previous year, and only 3 had received a service credit that covered more than a fraction of their loss [[11]](https://interviews.example.net/buyers-q2-2026). The lesson for sourcing is that the headline guarantee matters less than the specific terms: what counts as downtime, how it is measured, and what the supplier pays when it fails.

Three consequences follow for a sourcing plan.

1. Capacity that is available in 2027 was largely financed and ordered in 2025 and 2026. A supplier's promises about capacity beyond 18 months should be treated as plans, not as inventory, and a buyer should ask what has been ordered and what power has been contracted.
2. The tightest capacity will be at the newest hardware generation, and buyers that insist on the newest accelerators will wait longest and pay most. Many inference workloads do not need them: a model that fits comfortably in the memory of the previous generation runs at a lower price per token on the older hardware, which is likely to be in plentiful supply from 2028 as the hyperscalers retire it from training work.
3. Geography is part of the supply picture. Export controls restrict which accelerators can be shipped to which countries, and the rules have changed several times since 2023 [[12]](https://policy.example.com/export-controls-capacity). A buyer with operations in several regions needs a view of where it can legally and practically run each workload, and should not assume that capacity in one region can substitute for capacity in another.

The supply outlook is easier than it was in 2024 but not easy. The baseline expects the market to be roughly in balance by 2029, with accelerator output keeping pace with demand and the memory constraint easing, and a reasonable probability of oversupply in 2030 and 2031 if the build-out outruns adoption. The year-by-year pattern matters more to a buyer than the endpoint. Scarcity in 2027 and 2028 argues for reserving capacity early and paying a premium for certainty. Plenty in 2030 and 2031 argues for keeping later commitments short and including price-reset clauses.

Several supply-side events could change that picture, and a sourcing team should keep a watch on them.

- A new generation of accelerators could arrive earlier than the 14-month cadence, which would make a purchase of the current generation less attractive and push rental prices for it down.
- A shortfall in advanced packaging could cut accelerator output by 10% to 20% in a year, which in 2027 would take roughly 1 to 2 million units out of the market.
- A major grid or cooling failure at a large site could take capacity offline for weeks, and the recovery would draw on the same spare capacity other buyers are using.
- A change in export rules could close or open a region to a given class of accelerator at short notice.
- A large buyer, such as a government or a hyperscaler, could pre-empt supply with a very large order.

The best protection against all of these is diversity: more than one supplier, more than one region and more than one hardware generation in the buyer's portfolio. This has a cost, because it multiplies the number of contracts to manage and the number of environments to test against, and Part 2 weighs that cost against the risks above.

This closes Part 1. The picture it paints is of a market that grows quickly, with demand that is deepening as well as widening, prices that are falling by roughly a third a year, and supply that is tight now and easing toward the end of the window. For a buyer, the first half of the window favours reserving what it needs and the second half favours flexibility. Part 2 describes who the suppliers are and how a buyer can structure its contracts to follow that pattern.

## Sources

1. [Inference Compute Spend Tracker, 2026 edition](https://marketdata.example.org/inference-spend-tracker-2026) — https://marketdata.example.org/inference-spend-tracker-2026
2. [Enterprise AI Adoption Survey 2026](https://surveys.example.net/enterprise-ai-adoption-2026) — https://surveys.example.net/enterprise-ai-adoption-2026
3. [Hyperscaler Capital Expenditure Review](https://research.example.com/hyperscaler-capex-2026) — https://research.example.com/hyperscaler-capex-2026
4. [Model Pricing Archive 2024–2026](https://pricing.example.org/model-price-archive) — https://pricing.example.org/model-price-archive
5. [Agentic Workloads and Token Demand](https://papers.example.net/agentic-token-demand) — https://papers.example.net/agentic-token-demand
6. [Accelerator Supply Outlook 2027](https://supply.example.com/accelerator-outlook-2027) — https://supply.example.com/accelerator-outlook-2027
7. [Data Centre Power Availability by Region](https://power.example.org/dc-power-availability) — https://power.example.org/dc-power-availability
8. [High-Bandwidth Memory Supply Note](https://components.example.net/hbm-supply-note) — https://components.example.net/hbm-supply-note
9. [Neocloud Market Overview](https://cloudwatch.example.com/neocloud-overview) — https://cloudwatch.example.com/neocloud-overview
10. [Inference Efficiency Trends](https://engineering.example.org/inference-efficiency-trends) — https://engineering.example.org/inference-efficiency-trends
11. [Enterprise Buyer Interviews, Q2 2026](https://interviews.example.net/buyers-q2-2026) — https://interviews.example.net/buyers-q2-2026
12. [Export Controls and Regional Capacity Brief](https://policy.example.com/export-controls-capacity) — https://policy.example.com/export-controls-capacity
