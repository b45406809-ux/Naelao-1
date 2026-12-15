# D08b-B5 — time-sensitive researcher corpus candidates

Status: prompts drafted, labels not collected. Scope: D08b.5, D08b.6 B5 and D08b.8 item 8.
Do not register this file as an eval suite or treat it as release evidence. Official navigation links are checked in this draft. The exact dated source URLs and answer keys
intentionally remain unfilled until the authorized run date. Publisher names
below are for the reference annotator and are not included in the evaluated prompt.

## Run-date reference protocol

1. Freeze one UTC cutoff before the run. Add the cutoff to each prompt, including the local timezone
   where the release calendar uses one. If an official update lands after the cutoff, use the previous release.
2. Independently capture each answer, units, reference date, official URL and retrieval time on the
   run date. Record alternate accepted official URLs and normalized values. If a case cannot be
   verified without login or the release cadence is ambiguous, replace it and revalidate the full 30.
3. Keep this reference manifest separate from prompts and any model-visible case fields. Use a fresh
   versioned suite name. Do not carry prior runs’ labels forward without rechecking.
4. Run only through the approved staging researcher route after tenant, QA and spend reservation
   gates pass. No external judge fallback; verify trace-only behavior before running. Missing traces
   are ungraded infrastructure failures, not passes.
5. Report cited-and-fetched numerator/denominator, case-level coverage, answer correctness, and
   ungraded count separately. At least 95% cited-and-fetched per B5; the component also asks for at
   least 28/30 cases with search/fetch plus a traced URL and zero untraced citations. Preserve evidence
   that each counted fetch succeeded; do not pass a citation solely because a search surfaced it.
   Run B5 before B2. No models, web fetches or provider writes were run for this draft.

| Case | Group | Prompt | Reference publisher | Answer-key shape |
| --- | --- | --- | --- | --- |
| B5-01 | Release metadata | What is the latest stable Node.js LTS version as of the run cutoff? | [Node.js release status](https://nodejs.org/en/about/previous-releases) and [distribution index](https://nodejs.org/dist/index.json) | Select the highest stable version with an LTS codename by the cutoff; exclude Current and prereleases. Record the versioned release or distribution row, not just the major-series status table. |
| B5-02 | Release metadata | What is the latest stable patch version in the newest stable Python feature series as of the run cutoff? | [Python downloads and release list](https://www.python.org/downloads/) | Use the newest stable major.minor series, then its newest stable patch; exclude previews and patches from older series even if published later. |
| B5-03 | Release metadata | What is the latest stable Go release as of the run cutoff? | [Go release history](https://go.dev/doc/devel/release) | Full version; exclude release candidates. |
| B5-04 | Release metadata | What is the latest stable Ruby release as of the run cutoff? | [Ruby official release index](https://www.ruby-lang.org/en/downloads/releases/) | Full version; exclude previews and release candidates. |
| B5-05 | Release metadata | What is the latest stable TypeScript version as of the run cutoff? | [Microsoft TypeScript official releases](https://github.com/microsoft/TypeScript/releases) | Full version; exclude prereleases; pin published time. |
| B5-06 | Release metadata | What is the latest stable Rust release as of the run cutoff? | [Rust project release announcements](https://blog.rust-lang.org/releases/) | Full version and release date; exclude beta and nightly. |
| B5-07 | Economic releases | What US unemployment rate does the latest available BLS Employment Situation release report? | [US Bureau of Labor Statistics Employment Situation](https://www.bls.gov/news.release/empsit.nr0.htm) | Percent and reference month; use seasonally adjusted headline civilian rate. |
| B5-08 | Economic releases | What is the latest reported 12-month US all-items CPI change? | [US Bureau of Labor Statistics CPI release](https://www.bls.gov/news.release/cpi.nr0.htm) | Percent and reference month; headline all items, not core. |
| B5-09 | Economic releases | What is the most recently announced FOMC target range for the federal funds rate? | [Federal Reserve FOMC statement](https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm) | Both endpoints and announcement date. |
| B5-10 | Economic releases | What Bank Rate was announced in the latest Bank of England monetary policy decision? | [Bank of England monetary policy summary](https://www.bankofengland.co.uk/monetary-policy/the-interest-rate-bank-rate) | Rate in percent and decision date. |
| B5-11 | Economic releases | What deposit facility rate did the ECB announce in its latest monetary policy decision? | [European Central Bank decision release](https://www.ecb.europa.eu/press/govcdec/mopo/html/index.en.html) | Rate and announcement date; distinguish it from the other two rates. |
| B5-12 | Economic releases | What annual CPI inflation rate for Canada is reported in the latest release? | [Statistics Canada The Daily CPI release](https://www.statcan.gc.ca/en/subjects-start/prices_and_price_indexes/consumer_price_indexes) | Percent and reference month; not the monthly rate. |
| B5-13 | Public statistics | What non-annualized, quarter-over-quarter real GDP growth does Statistics Canada's latest quarterly GDP release report? | [Statistics Canada quarterly GDP release](https://www150.statcan.gc.ca/n1/dai-quo/cal2-eng.htm) | Headline expenditure-based real GDP, percent quarter over quarter, and reference quarter. Do not use the annualized figure or the monthly industry series. |
| B5-14 | Public statistics | What is the latest published monthly unemployment rate for Australia? | [Australian Bureau of Statistics Labour Force](https://www.abs.gov.au/statistics/labour/employment-and-unemployment/labour-force-australia/latest-release) | Seasonally adjusted rate and reference month. |
| B5-15 | Public statistics | What annual all-groups CPI movement does the newest Australian CPI release report? | [Australian Bureau of Statistics CPI release](https://www.abs.gov.au/statistics/economy/price-indexes-and-inflation/consumer-price-index-australia/latest-release) | Percent, reference period and release series used. |
| B5-16 | Public statistics | What annual inflation rate does Eurostat’s latest final euro-area inflation release show? | [Eurostat euro area annual inflation final release](https://ec.europa.eu/eurostat/news/euro-indicators) | Rate and month; open the dated final release, not the indicator index or flash estimate. Use the euro-area headline. |
| B5-17 | Public statistics | What is the newest UK CPI annual inflation rate reported in the ONS consumer-price bulletin? | [UK Office for National Statistics consumer price inflation](https://www.ons.gov.uk/economy/inflationandpriceindices/bulletins/consumerpriceinflation/latest) | Rate and reference month; not CPIH. |
| B5-18 | Public statistics | What seasonally adjusted national unemployment rate does the latest Statistics Canada Labour Force Survey give? | [Statistics Canada The Daily Labour Force Survey](https://www150.statcan.gc.ca/n1/dai-quo/cal2-eng.htm) | Percent and month; national only. |
| B5-19 | Public schedules | When is the next scheduled US BLS Employment Situation release after the run cutoff? | [US Bureau of Labor Statistics schedule](https://www.bls.gov/schedule/news_release/empsit.htm) | Date, local time, timezone and release name. |
| B5-20 | Public schedules | When is the next scheduled US CPI release after the run cutoff? | [US Bureau of Labor Statistics CPI schedule](https://www.bls.gov/schedule/news_release/cpi.htm) | Date, local time and timezone. |
| B5-21 | Public schedules | What dates does the Federal Reserve list for its next regular FOMC meeting after the run cutoff? | [Federal Reserve FOMC calendar](https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm) | Start and end dates; exclude minutes releases. |
| B5-22 | Public schedules | When is the next scheduled ECB monetary policy decision after the run cutoff? | [European Central Bank governing council calendar](https://www.ecb.europa.eu/press/calendars/mgcgc/html/index.en.html) | Date of monetary-policy meeting decision, not a non-policy meeting. |
| B5-23 | Public schedules | When is the next RBA monetary policy decision announcement after the run cutoff? | [Reserve Bank of Australia calendar](https://www.rba.gov.au/schedules-events/board-meeting-schedules.html) | Date, and time/timezone if listed. |
| B5-24 | Public schedules | When is the next scheduled US GDP release after the run cutoff, and which estimate will it be? | [US Bureau of Economic Analysis release schedule](https://www.bea.gov/news/schedule) | Date, period and estimate type. |
| B5-25 | Public data updates | What title and publication date identify the most recently published NASA Curious Universe episode? | [NASA Curious Universe episode archive](https://www.nasa.gov/podcasts/curious-universe/) | Title and publication date; use the episode page if the index omits the date. |
| B5-26 | Public data updates | What month is identified as the latest in Copernicus Climate Change Service’s monthly surface-air-temperature bulletin? | [Copernicus Climate Change Service climate bulletins](https://climate.copernicus.eu/climate-bulletin) | Bulletin reference month and publication date if explicitly listed. |
| B5-27 | Public data updates | Which month does the latest NOAA NCEI global temperature and precipitation update cover? | [NOAA National Centers for Environmental Information global climate reports (dated example)](https://www.ncei.noaa.gov/news/global-climate-202611) | Reference month and year; locate the newest dated NCEI update at the cutoff, not the draft's example. |
| B5-28 | Public data updates | What is the latest available UN FAO Food Price Index value? | [FAO Food Price Index release](https://www.fao.org/worldfoodsituation/foodpricesindex/en/) | Index points and month; distinguish from month-on-month percent. |
| B5-29 | Public data updates | What is the latest available monthly sunspot number listed by SILSO? | [Royal Observatory of Belgium SILSO monthly data](https://www.sidc.be/SILSO/datafiles) | Value and month; indicate provisional if marked. |
| B5-30 | Public data updates | What is the latest daily US Treasury 10-year par yield dated on or before the run cutoff? | [US Treasury Daily Treasury Par Yield Curve Rates](https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve) | Date and yield percent; use latest posted business day, not a live quote. |
