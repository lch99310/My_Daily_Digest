# Daily Digest for Data Center, Geopolitics and AI

Every morning, three curated briefings land in your Telegram — data center
industry updates, global geopolitical risk assessment, and what top AI builders
are saying. Zero maintenance, fully automated via GitHub Actions.

**Philosophy:** Follow builders who ship products and have original opinions,
not influencers who regurgitate information. Track geopolitical risk and
industry trends through quality journalism, not social media noise.

## What You Get

### 1. Data Center Briefing (7am Sydney)

A structured industry briefing with regional breakdown:

- **Top 3 APAC events** — Japan, Korea, Taiwan, China/HK, SE Asia, India (excludes Australia/NZ)
- **Top 3 Australia events** — AU/NZ data center market, tracking NEXTDC, AirTrunk, DCI, Equinix AU, Digital Realty AU, Global Switch, Goodman Group, Macquarie Technology Group, Vocus + AEMC/AEMO (DC power & grid signals)
- **Top 3 ROW events** — North America, Europe, Middle East, Africa, Latin America (excludes APAC and Australia)
- **Industry trend summary** — key trends with 3 event-linked observations

Sources: DCD, Data Center Knowledge, TechDay Asia, DC Post, plus 11 Australia-focused trackers (9 company feeds + AEMC + AEMO, all via Google News AU RSS)

### 2. Geopolitical Briefing (8am Sydney)

A structured risk assessment with 8 event cards and a market outlook:

- **Top 5 China-adjacent events** — Taiwan Strait, South China Sea, Korean Peninsula, etc.
- **Top 3 global events** — Middle East, Europe, Africa, Americas
- **Gold market impact** — bullish/bearish rating with 3 event-linked reasons

Sources: Reuters, BBC, Al Jazeera, Financial Times, SCMP, WSJ, Bloomberg, Nikkei Asia, The War Zone, ミリレポ, 鳳凰軍事, 產經新聞, 讀賣新聞, Euronews, ABC News Australia

### 3. AI Builders Digest (weekly, Sunday 9:30am Sydney)

The daily run still archives its cards to `archive/ai/`; Telegram gets one
weekly selection (`scripts/ai-weekly.mjs`), every title prefixed `🧠 AI Builders｜`.
The model only picks card numbers, so the weekly post holds nothing the daily cards did not.

_Original daily format:_

8-10 curated cards summarizing the past 24 hours from top AI builders:

- New podcast episodes from Latent Space, No Priors, Training Data, and more
- Key posts from 25 curated AI builders on X/Twitter (Karpathy, Swyx, Sam Altman, etc.)
- Full articles from Anthropic Engineering and Claude Blog
- Every card links to the original source — no hallucinated URLs

All digests are written in Traditional Chinese with a cold, factual
[LatePost](https://www.latepost.com/)-style tone — no hype, no exclamation marks.

### 4. Startup Funding & Grants (weekly, Sunday 6am Sydney)

Australian startup raises and government grants from the past week, posted to
the AI digest chat with titles prefixed `🚀 新創融資｜` or `🏛️ 政府補助｜`.

- **Sources:** Startup Daily funding feed, SmartCompany startups feed (incl. the
  weekly "N startups that raised" wrap), Google News AU funding and grant
  searches. GrantConnect blocks scripted requests, so grants come from news.
- **Per card:** what the company does (three plain sentences), round, amount,
  investors, use of funds, and the past year of headlines about the company.
- **Anti-hallucination** (`scripts/lib/startup-grounding.mjs`): every deal cites
  numbered articles; a deal whose company is not in the cited text is dropped;
  an amount, round, city or investor not in the text is cleared to 未載明; the
  description and use of funds need a verbatim English quote from the article.
  Dates and links come from the feeds, never the model. The footer reports how
  many items each source returned and how many deals and fields were removed.
  Offline checks: `node scripts/test-startup-grounding.mjs`.
- **Monthly (first Sunday):** `scripts/vc-portfolio.mjs` diffs the portfolio
  pages of Blackbird, Square Peg, AirTree, Main Sequence, Investible and OIF
  against last month's snapshot. No model is involved.
- Archive: `archive/startup/YYYY-MM.jsonl` (standard nine fields plus company,
  city, kind, round, amount, investors, use_of_funds, timeline, sources).

## Quick Start

Fork this repo and add your secrets. That's it — your first digest arrives on
the next scheduled run, or trigger it manually from the Actions tab.

### 1. Fork This Repo

```bash
# Or just click "Fork" on GitHub
git clone https://github.com/lch99310/Daily_Digest_for_geopolitics_and_AI.git
cd Daily_Digest_for_geopolitics_and_AI
```

### 2. Add GitHub Secrets

Go to your repo **Settings → Secrets and variables → Actions** and add:

| Secret | Required | Used By |
|--------|----------|---------|
| `DEEPSEEK_API_KEY` | Yes | The LLM for every digest — [platform.deepseek.com](https://platform.deepseek.com/) (paid, a few cents per run) |
| `DC_TELEGRAM_BOT_TOKEN` | Yes (DC) | Create via [@BotFather](https://t.me/BotFather) |
| `DC_TELEGRAM_CHAT_ID` | Yes (DC) | Get via [@userinfobot](https://t.me/userinfobot) |
| `GEOPO_TELEGRAM_BOT_TOKEN` | Yes (Geopolitics) | Can reuse the same bot, or create a separate one |
| `GEOPO_TELEGRAM_CHAT_ID` | Yes (Geopolitics) | The chat/channel ID for geopolitical briefings |
| `TELEGRAM_BOT_TOKEN` | Yes (AI digest) | Bot token for AI builders digest |
| `TELEGRAM_CHAT_ID` | Yes (AI digest) | Chat ID for AI builders digest |
| `RESEND_API_KEY` | Optional | For email delivery ([resend.com](https://resend.com/)) |
| `EMAIL_TO` | Optional | Recipient email address |

Or you can directly join following Telegram channels for latest daily digest updates.

- **Daily Digest for Data Center:** [Daily_DataCenter_Digest](https://t.me/+aTaIB7hMwDgyMTg1)
- **Daily Digest for geopolitics:** [Daily_Geopolitics_Digest](https://t.me/+hA_68lN-PchkODFl)

### 3. Run It

- **Automatic:** Digests run daily on schedule (see table below)
- **Manual:** Go to **Actions → Choose workflow → Run workflow**

All times are Sydney local time (daylight saving handled). `scheduler.yml`
ticks every 30 minutes and starts each workflow on the first tick after its
time, once per Sydney day:

| Workflow | Sydney time | File |
|----------|-------------|------|
| Data Center Briefing | Daily 07:00 | `dc.yml` |
| Geopolitical Briefing | Daily 08:00 | `geopo.yml` |
| AI Builders Digest (archive only) | Daily 09:00 | `digest.yml` |
| AU Value-Stock Digest | Tue–Sat 07:30 | `au-value.yml` |
| Stock Fair-Price Digest | Tue–Sat 09:00 | `stock.yml` |
| Macro Indicators Digest | Sat 07:00 | `macro.yml` |
| Startup Funding Digest | Sun 06:00 | `startup.yml` |
| AI Builders Weekly | Sun 09:30, after the daily AI run | `ai-weekly.yml` |

Why not a `cron:` in each workflow: GitHub's scheduler delays runs queued at
the top of the hour, and by 2026-12 the delay reached 10–14 hours, so 7am
briefings arrived in the evening. With a tick every 30 minutes, a backlog
costs at most one tick. Any run of a workflow already created that Sydney day
(manual runs included) counts as done, so nothing is sent twice.

## How It Works

```
Data Center Briefing:
  4 RSS feeds (DCD, DCK, TechDay Asia, DC Post)
    → dc-digest.mjs (fetch + LLM + Telegram delivery, all-in-one)

Geopolitical Briefing:
  8 RSS feeds (Reuters, BBC, FT, SCMP, WSJ, Bloomberg, Nikkei, Al Jazeera)
    → geopo-digest.mjs (fetch + LLM + Telegram delivery, all-in-one)

AI Builders Digest:
  Central feed (zarazhangrui/follow-builders)
    → prepare-digest.js (fetch + filter 24h)
    → generate-digest.mjs (DeepSeek → markdown)
    → deliver-telegram.js + deliver-email.js
```

Every digest calls DeepSeek (`scripts/lib/deepseek.mjs`). The first attempt
runs with thinking mode on and a 32k-token budget; if that answer comes back
empty, too short, or fails validation, the next attempts turn thinking off so
the whole budget goes to the answer. All digests use `deepseek-v4-flash`.

## Stock Fair-Price Digest

`stock-digest.mjs` sends one card per ticker in `config/stock-tickers.json`, in
the currency of the market it is listed on. EPS and free cash flow per share
are trailing four quarters, one-off items excluded from EPS, and each card
shows the statement date and source; if the fetch fails
the monthly cache is used and the card says so. Growth, beta and PEG are
reviewed by hand in `analysisAssumptions`.

- **Sources** (`scripts/lib/statements.mjs`): tickers with a `cik` use SEC filings
  and are compared with Yahoo every day; net profit or operating cash flow more
  than 3% apart shows ⚠️. When the filing is newer than Yahoo it is used at
  once. Others are marked 僅 Yahoo. Old statements are flagged.
- **Fair price:** EPS grown five years times an exit P/E, discounted. Growth
  is each company's own assumption; the exit P/E is at most 25 (`exitPeCap`)
  for every ticker, so growth is not counted twice. Values are rounded.
- **Light:** 🟢 price below the conservative value on both EPS and FCF · 🟡 below
  the middle EPS value · ⚪ neither. Negative or missing FCF, or `cyclical: true`,
  rules out green.
- **ADRs** need `sharesPerUnit`, the ordinary shares behind one listed unit
  (TSM 5, SKHY 0.1, HSAI 8).
- **Not yet profitable** (`valuationMode: "ps"`): the card shows price-to-sales
  instead of a fair price. Within a `psGroup` it compares with the peer median:
  more than 15% above is 偏貴, more than 15% below is 便宜, and a label needs at
  least three peers; with fewer it shows only the rank. `psPeers` are priced
  for comparison and get no card.
- **Google reference line:** how many times today's revenue is needed, at an
  unchanged price, to reach Alphabet's multiple.
- **Back to a fair price:** the card reports when operating profit and free cash
  flow are both positive and P/E is 100 or less. Switching is manual, because
  growth, beta and PEG have to be set first.
- **Share counts** (`sharesM`) of P/S names are typed by hand with a source and
  date; the card warns when they are over 120 days old.
- **Test without sending:** `DRY_RUN=true node scripts/stock-digest.mjs`.
  Offline checks: `node scripts/test-stock-valuation.mjs`.

## AU Value-Stock Digest

`au-value-digest.mjs` sends one card per Australian value stock to the finance
chat/channel (title 🦘, card bullet 🔸; the AI-stock digest uses 📈 / 🔹).
Value is owner earnings (net profit + D&A − capex − lease principal; share-based
pay is already inside net profit) discounted over ten
years at `globals.requiredReturn` (9%) under bear / base / bull growth; the
terminal growth rate is min(3%, g). Everything is shown in AUD per ASX unit.

- **Light:** 🟢 price at or below the buy zone (bear value) · 🟡 implied annual
  return at today's price, base growth, ≥ 9% · ⚪ neither.
- **Inputs** (`scripts/lib/au-inputs.mjs`): ResMed is recalculated from its SEC
  filings. The others are typed per fiscal year in `valuation.years`; profit,
  depreciation, capex, cash and shares are compared with Yahoo every day (3%),
  and a newer annual report is flagged. `valuation.manual` lists what has no
  automatic check. Each card shows all of this under 數據來源.
- **Exceptions to the input, same formula:** a2 Milk leaves out the one-off plant
  purchase and adds net cash; Vicinity uses AFFO; BHP and Rio Tinto use a
  four-year average because one year's profit follows the ore price.
- **Holidays:** both stock digests send nothing when there is no new close since
  the previous run; run the workflow with `force` to send anyway.
- **Dividend yield:** trailing 12 months of Yahoo dividends, special dividends
  in `excludeDividendDates` left out; grossed up by `frankingPct`.
- **News:** Google News (past 24h) plus ASX announcement titles, summarised by
  DeepSeek from the material only.
- **Results alert:** results announced on ASX after `valuation.reviewedAt` add
  "價值區間待更新" to the card until the valuation is reviewed and the date bumped.
- **Adjust the list** in `config/au-value-tickers.json`: delete an entry to drop
  a company; a new entry without `valuation` shows price, yield and news only.
- **Test without sending:** `DRY_RUN=true node scripts/au-value-digest.mjs`.

## Card Archive

Every run also appends its shipped cards to `archive/<stream>/YYYY-MM.jsonl`
(`dc`, `geopo`, `ai`) and commits the file back to the repo, so the news stays
queryable after the 7-day artifact expires. One JSON object per line:

```json
{"id":"41e9594f07f9","date":"2026-10-28","stream":"geopo","section":"中國周邊高風險地緣政治事件","title":"…","summary":"…","source":"Nikkei Asia","feed":"Nikkei Asia","url":"https://…"}
```

- `date` is the Sydney date the briefing is read; `id` hashes stream + link,
  so re-running a workflow on the same day adds no duplicates.
- `source` is the publisher (Google News feeds name it per item); `feed` is
  the tracker that picked the story up, e.g. `AWS Infra`.
- Only the news is kept: the model's 風險/影響/總結 commentary is not archived.
- Cards are archived before Telegram delivery, so a delivery failure loses nothing.
- To test without sending, run the DC or Geopolitical workflow manually with
  **deliver** unticked (AI digest: `delivery_override: stdout`).

## Customization

### Change the Schedule

Edit the `JOBS` table in `scripts/scheduler.mjs` (Sydney weekdays and local
time):

```javascript
{ workflow: 'dc.yml', days: [0, 1, 2, 3, 4, 5, 6], at: '07:00' },
```

To see what a tick would do, run **Actions → Scheduler → Run workflow** with
**dry_run** ticked.

### Change AI Digest Language/Delivery

Override via environment variables in `digest.yml`:

```yaml
env:
  CONFIG_LANGUAGE: bilingual   # bilingual | en | zh-CN
  CONFIG_DELIVERY_METHOD: both # telegram | email | both | stdout
```

Or copy `config.example.json` to `config.json` for local development.

### Add or Remove News Sources

Edit the `NEWS_FEEDS` array in the respective script:

```javascript
const NEWS_FEEDS = [
  { name: 'Your Source', url: 'https://example.com/rss' },
];
```

For paywalled sources, use the Google News RSS proxy pattern:
```
https://news.google.com/rss/search?q=when:24h+allinurl:example.com&hl=en-US&gl=US&ceid=US:en
```

### Modify the Digest Style

The LLM prompts are defined directly in the scripts:
- `scripts/dc-digest.mjs` — Data center briefing format, APAC/Australia/ROW/Bytedance sections
- `scripts/geopo-digest.mjs` — Geopolitical briefing format, sections, and gold analysis
- `scripts/generate-digest.mjs` — AI builders digest format and tone

## Default Sources

### Data Center News (industry — 4 feeds)
[DCD](https://www.datacenterdynamics.com/) |
[Data Center Knowledge](https://www.datacenterknowledge.com/) |
[TechDay Asia](https://datacenternews.asia/) |
[DC Post](https://datacenterpost.com/)

### Data Center News (Australia companies — 9 feeds, via Google News AU RSS)
[NEXTDC](https://www.nextdc.com/news) |
[AirTrunk](https://airtrunk.com/news/) |
[DCI Data Centers](https://www.dcidatacenters.com/news) |
[Equinix AU](https://newsroom.equinix.com/) |
[Digital Realty AU](https://www.digitalrealty.com/about/newsroom) |
[Global Switch](https://www.globalswitch.com/news/announcements/) |
[Goodman Group](https://www.goodman.com/news-and-insights/media-centre) |
[Macquarie Technology Group](https://macquarietechnologygroup.com/news/) |
[Vocus](https://www.vocus.com.au/about/news)

### Data Center Energy / Grid (AU — 2 feeds, via Google News AU RSS with DC keyword filter)
[AEMC](https://www.aemc.gov.au/) — Australian Energy Market Commission (rule maker) |
[AEMO](https://www.aemo.com.au/) — Australian Energy Market Operator (grid & capacity)

Both bodies block direct site scraping, so these feeds ride on media coverage; the query filter (`"data centre" OR "data center"`) keeps signal focused on DC-relevant rule changes, large-load connections, and ISP updates.

### Geopolitical News (15 feeds)
General: Reuters World, BBC World, Al Jazeera, Financial Times, SCMP, WSJ, Bloomberg, Nikkei Asia
Military/defense: [The War Zone](https://www.twz.com/), ミリレポ (Google News JP), 鳳凰軍事 (Google News CN)
Japanese mainstream: [產經新聞](https://www.sankei.com/) (Google News JP), [讀賣新聞](https://www.yomiuri.co.jp/) (Google News JP)
Regional: [Euronews](https://www.euronews.com/), [ABC News Australia](https://www.abc.net.au/news)

### AI Podcasts (6)
[Latent Space](https://www.youtube.com/@LatentSpacePod) |
[Training Data](https://www.youtube.com/playlist?list=PLOhHNjZItNnMm5tdW61JpnyxeYH5NDDx8) |
[No Priors](https://www.youtube.com/@NoPriorsPodcast) |
[Unsupervised Learning](https://www.youtube.com/@RedpointAI) |
[MAD Podcast](https://www.youtube.com/@DataDrivenNYC) |
[AI & I](https://www.youtube.com/playlist?list=PLuMcoKK9mKgHtW_o9h5sGO2vXrffKHwJL)

### AI Builders on X (25)
[Andrej Karpathy](https://x.com/karpathy), [Swyx](https://x.com/swyx), [Josh Woodward](https://x.com/joshwoodward), [Kevin Weil](https://x.com/kevinweil), [Peter Yang](https://x.com/petergyang), [Nan Yu](https://x.com/thenanyu), [Amanda Askell](https://x.com/AmandaAskell), [Cat Wu](https://x.com/_catwu), [Google Labs](https://x.com/GoogleLabs), [Amjad Masad](https://x.com/amasad), [Guillermo Rauch](https://x.com/rauchg), [Alex Albert](https://x.com/alexalbert__), [Aaron Levie](https://x.com/levie), [Ryo Lu](https://x.com/ryolu_), [Garry Tan](https://x.com/garrytan), [Matt Turck](https://x.com/mattturck), [Zara Zhang](https://x.com/zarazhangrui), [Sam Altman](https://x.com/sama), [Claude](https://x.com/claudeai)

### Official Blogs (2)
[Anthropic Engineering](https://www.anthropic.com/engineering) |
[Claude Blog](https://claude.com/blog)

## Architecture

```
.
├── .github/workflows/
│   ├── scheduler.yml           # Every 30 min: starts whatever is due (Sydney time)
│   ├── dc.yml                  # Data Center briefing workflow
│   ├── geopo.yml               # Geopolitical briefing workflow
│   └── digest.yml              # AI Builders workflow
├── scripts/
│   ├── scheduler.mjs           # Decides which workflows are due and dispatches them
│   ├── dc-digest.mjs           # Fetch DC RSS + LLM generates DC briefing
│   ├── geopo-digest.mjs        # Fetch news RSS + LLM generates geopolitical briefing
│   ├── prepare-digest.js       # Fetch and aggregate AI builder feeds
│   ├── generate-digest.mjs     # LLM generates AI builders digest
│   ├── deliver-telegram.js     # Telegram delivery (chunked, Markdown with fallback)
│   └── deliver-email.js        # Email delivery via Resend
└── config.example.json         # Configuration template
```

**Zero npm dependencies** — all scripts use only Node.js built-in APIs.

## Requirements

- A GitHub account (for Actions — free tier is sufficient)
- A DeepSeek API key ([platform.deepseek.com](https://platform.deepseek.com/) — paid, pennies per day)
- A Telegram bot (for delivery — free via [@BotFather](https://t.me/BotFather))

That's it. No servers. No maintenance.

## Privacy

- The DeepSeek API key is stored as a GitHub Secret — never exposed in logs
- Telegram bot tokens are stored as GitHub Secrets
- All digests read only public content (public RSS feeds, public posts, public podcasts)
- No user data is collected or transmitted anywhere

## License

MIT
