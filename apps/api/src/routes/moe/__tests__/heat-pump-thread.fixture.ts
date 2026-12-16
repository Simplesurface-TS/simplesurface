/** Run 7c857bdc (heat pump, 15 Oct): the first answer as saved, before the correction round, and the 50 session sources. */
import type { MessageSegment } from "../persistence.js";

export const HP_FIRST_ANSWER: MessageSegment[] = [
  {
    type: "text",
    text: "## UK heat pump installer market — client briefing\n\n**Size.** The UK installed a record ~60,000 MCS-certified heat pumps in 2024, up 43% on 2023's 40,426",
  },
  {
    type: "cite",
    toolUseId: "cite-479cbbde-bdea-4e4b-a80c-acf2af40cdee-1",
    sourceIds: ["s19", "s11"],
  },
  {
    type: "text",
    text: ". Total heat pump sales (including new-build and non-subsidised installs) were just under 100,000 in 2024, per the Heat Pump Association",
  },
  {
    type: "cite",
    toolUseId: "cite-479cbbde-bdea-4e4b-a80c-acf2af40cdee-2",
    sourceIds: ["s38", "s39"],
  },
  {
    type: "text",
    text: ". On value, ~100,000 installs at an average installed cost of roughly £12,000 implies a market of about **£1.2bn** in 2024; the average installed cost is cited at £11,810–£11,960, of which ~£3,680 is installation labour",
  },
  {
    type: "cite",
    toolUseId: "cite-479cbbde-bdea-4e4b-a80c-acf2af40cdee-3",
    sourceIds: ["s30", "s31"],
  },
  {
    type: "text",
    text: ". Note MCS data captures only about half of all deployment",
  },
  {
    type: "cite",
    toolUseId: "cite-479cbbde-bdea-4e4b-a80c-acf2af40cdee-4",
    sourceIds: ["s1"],
  },
  {
    type: "text",
    text: ".\n\n**Growth.** Installations have climbed from ~47,100 in 2020 and 53,704 in 2021 to the 2024 record",
  },
  {
    type: "cite",
    toolUseId: "cite-479cbbde-bdea-4e4b-a80c-acf2af40cdee-5",
    sourceIds: ["s3", "s1"],
  },
  {
    type: "text",
    text: ". Subsidised installs rose 52% in 2024",
  },
  {
    type: "cite",
    toolUseId: "cite-479cbbde-bdea-4e4b-a80c-acf2af40cdee-6",
    sourceIds: ["s38"],
  },
  {
    type: "text",
    text: ". This is still far short of the 600,000-a-year target for 2028",
  },
  {
    type: "cite",
    toolUseId: "cite-479cbbde-bdea-4e4b-a80c-acf2af40cdee-7",
    sourceIds: ["s22"],
  },
  {
    type: "text",
    text: ".\n\n| Year | MCS-certified installs | Total sales |\n|---|---|---|\n| 2020 | ~47,100 (GB) | — |\n| 2021 | 53,704 | — |\n| 2022 | — | ~55,000 |\n| 2023 | 40,426 | ~60,000 |\n| 2024 | ~60,000 | ~100,000 |\n\n**Leading installers.** The market is fragmented — 5,000+ MCS-certified contractors, 58% heat-pump certified (~2,900 firms), and 1,061 companies registered for the Boiler Upgrade Scheme",
  },
  {
    type: "cite",
    toolUseId: "cite-479cbbde-bdea-4e4b-a80c-acf2af40cdee-8",
    sourceIds: ["s11", "s6"],
  },
  {
    type: "text",
    text: ". The clear leader is **Octopus Energy**, which calls itself the UK's largest heat pump installer and the largest on the Boiler Upgrade Scheme, with £50m–£75m invested",
  },
  {
    type: "cite",
    toolUseId: "cite-479cbbde-bdea-4e4b-a80c-acf2af40cdee-9",
    sourceIds: ["s25", "s27", "s26"],
  },
  {
    type: "text",
    text: ". **British Gas (Centrica)** is the main incumbent rival, cutting prices to win share and partnering with Hive",
  },
  {
    type: "cite",
    toolUseId: "cite-479cbbde-bdea-4e4b-a80c-acf2af40cdee-10",
    sourceIds: ["s8", "s36"],
  },
  {
    type: "text",
    text: ". **Aira**, the Swedish entrant backed by £300m, launched in 2023–24 with a subscription model and aims for one million installs over a decade",
  },
  {
    type: "cite",
    toolUseId: "cite-479cbbde-bdea-4e4b-a80c-acf2af40cdee-11",
    sourceIds: ["s46", "s47"],
  },
  {
    type: "text",
    text: ". Precise market-share percentages are not published; Octopus's lead is asserted rather than quantified in public data.\n\nWould you like this turned into a formatted client report (Word or slides), and if so, who is the reader and what decision does it support?\n\n",
  },
];

export const HP_SOURCES: [string, string][] = [
  ["s1", "https://doi.org/10.5281/zenodo.8099472"],
  ["s10", "https://octopus.energy/press/hot-property-200000-homeowners-eye-octopus-heat-pumps/"],
  [
    "s11",
    "https://www.pv-magazine.com/2024/10/25/record-year-for-uk-heat-pump-installations-as-installer-numbers-surge/",
  ],
  [
    "s12",
    "https://www.thisismoney.co.uk/money/bills/article-13448067/Which-energy-firm-offering-cheapest-way-heat-pump.html",
  ],
  ["s13", "https://www.sec.gov/Archives/edgar/data/2023635/000167025424000607/document_2.pdf"],
  [
    "s14",
    "https://www.sec.gov/Archives/edgar/data/1895249/000155837025010044/cntm-20241231x10k.htm",
  ],
  [
    "s15",
    "https://www.sec.gov/Archives/edgar/data/1895249/000110465926044467/cntm-20251231x10k.htm",
  ],
  [
    "s16",
    "https://www.sec.gov/Archives/edgar/data/1895249/000110465926004265/cntm-20250930xs1.htm",
  ],
  [
    "s17",
    "https://www.sec.gov/Archives/edgar/data/1971828/000164117225015701/0001641172-25-015701.txt",
  ],
  ["s18", "https://www.sec.gov/Archives/edgar/data/1069202/000162828025004859/lii-20241231.htm"],
  ["s19", "https://mcscertified.com/2024-was-a-record-year-for-small-scale-renewables/"],
  ["s2", "https://doi.org/10.3233/atde240880"],
  ["s20", "https://www.coolingpost.com/uk-news/mcs-heat-pump-installs-reach-record-60000/"],
  [
    "s21",
    "https://www.edie.net/mcs-2024-broke-records-for-rooftop-solar-and-heat-pump-installations/",
  ],
  [
    "s22",
    "https://www.independent.co.uk/news/uk/home-news/heat-pump-installation-uk-grant-target-b2680115.html",
  ],
  [
    "s23",
    "https://www.standard.co.uk/business/business-news/jump-in-heat-pump-installations-in-2024-as-household-renewables-rise-to-new-high-b1205123.html",
  ],
  [
    "s24",
    "https://www.installeronline.co.uk/low-carbon/2024-was-a-record-year-for-small-scale-renewables/",
  ],
  [
    "s25",
    "https://www.birminghammail.co.uk/news/cost-of-living/octopus-energy-paying-customers-free-29461519",
  ],
  [
    "s26",
    "https://www.renewableenergyinstaller.co.uk/2025/01/octopus-energy-reports-staggering-increase-in-heat-pump-enquiries/",
  ],
  [
    "s27",
    "https://octopus.energy/press/Cosy-up-to-more-savings-Octopus-Energy-launches-new-off-peak-rate-for-heat-pump-customers/",
  ],
  [
    "s28",
    "https://www.cornwall-insight.com/press-releases/octopus-energy-becomes-gbs-largest-household-supplier/",
  ],
  ["s29", "https://eprints.whiterose.ac.uk/213940"],
  ["s3", "https://doi.org/10.1016/j.enpol.2025.114787"],
  ["s30", "https://doi.org/10.1016/j.esr.2024.101518"],
  ["s31", "https://doi.org/10.2139/ssrn.4837627"],
  ["s32", "https://doi.org/10.5255/ukda-sn-856706"],
  ["s33", "https://www.sciencedirect.com/science/article/pii/S2214629622001761"],
  ["s34", "https://www.sciencedirect.com/science/article/pii/S0306261924013977"],
  [
    "s35",
    "https://webcasts.centrica.com/results/2024-preliminary-results/files/Centrica-plc-2024-Preliminary-Results-Announcement.pdf",
  ],
  [
    "s36",
    "https://www.centrica.com/media-centre/news/2025/hive-announce-partnership-with-aira-to-catapult-heat-pump-adoption-in-the-uk/",
  ],
  ["s37", "https://www.gov.uk/government/statistics/heat-pump-deployment-statistics-december-2024"],
  ["s38", "https://www.bbc.co.uk/news/articles/c3e4nlxlq08o"],
  ["s39", "https://www.bbc.co.uk/news/articles/crmvl3remg2o"],
  ["s4", "https://doi.org/10.5255/ukda-sn-9050-2"],
  [
    "s40",
    "https://utilityweek.co.uk/octopus-predicts-threefold-rise-in-heat-pump-installations-this-year/",
  ],
  [
    "s41",
    "https://octopus.energy/press/new-data-finds-heat-pumps-are-winning-over-customers-and-now-theyre-easier-than-ever-to-install/",
  ],
  ["s42", "https://electricityinfo.org/news/heat-pumps-396/"],
  ["s43", "https://doi.org/10.1007/978-3-031-67583-6_9"],
  ["s44", "https://doi.org/10.7488/era/2524"],
  [
    "s45",
    "https://www.bloomberg.com/news/articles/2024-03-12/how-a-swedish-heat-pump-startup-plans-to-wean-europe-off-gas",
  ],
  [
    "s46",
    "https://www.installeronline.co.uk/low-carbon/aira-launches-heat-pump-business-in-the-uk/",
  ],
  [
    "s47",
    "https://www.thetimes.com/uk/environment/article/the-new-streaming-service-a-heat-pump-subscription-enterprise-network-nsq83t6bl",
  ],
  [
    "s48",
    "https://www.airahome.com/en-gb/news/aira-launches-state-of-the-art-heat-pump-with-smart-home-energy-solution",
  ],
  [
    "s49",
    "https://www.hvnplus.co.uk/news/aira-develops-first-heat-pump-to-drive-uk-service-expansion-13-03-2024/",
  ],
  [
    "s5",
    "https://figshare.com/articles/conference_contribution/Heat_pumps_and_the_UK_s_heat_decarbonisation_Lessons_from_an_Ofgem_dataset_of_more_than_2_000_domestic_installations/28946057",
  ],
  ["s50", "https://www.businessgreen.com/feature/4160893/aira-plans-bring-netflix-home-heating-uk"],
  ["s6", "https://link.springer.com/article/10.1007/s43979-024-00084-w"],
  [
    "s7",
    "https://impactmr.com/2025/08/04/powering-the-transition-how-ready-are-uk-energy-customers-for-low-carbon-technology/",
  ],
  [
    "s8",
    "https://www.bloomberg.com/news/articles/2023-01-16/centrica-cuts-heat-pump-cost-in-grab-for-uk-green-market-share",
  ],
  [
    "s9",
    "https://www.homebuilding.co.uk/news/octopus-and-british-gas-go-to-war-over-gbp500-heat-pump-claims",
  ],
];
