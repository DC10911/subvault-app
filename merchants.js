/*
 * Subvault merchant catalog — turns raw credit-card statement descriptors into the real service.
 * Pure data + pure functions, no I/O. UMD: window.Merchants in the browser, module.exports in Node.
 *
 * Verification policy (December 2026):
 *   verified: true  -> cancelUrl / cancelEmail were seen on the company's OWN domain (official help page,
 *                      terms page or official cancellation page) and that URL is listed in `sources`.
 *   verified: false -> official page could not be reached or found; cancelUrl is null unless it is an
 *                      official-domain URL quoted by independent guides (then `note` says so).
 *   confirmFrom      -> the brand's primary sending domains (matched with sub-domains), used only as a
 *                      filter for confirmation e-mails; the matcher must still check the body text.
 *   examples         -> descriptor spellings seen in the wild, each with where it was seen.
 */
(function (root) {
  "use strict";

  // ---------- shared sources ----------
  const SRC = {
    appleCancel: "https://support.apple.com/en-us/118428",
    appleBill: "https://support.apple.com/en-us/HT201382",
    appleBill2: "https://support.apple.com/en-us/120164",
    appleCard: "https://support.apple.com/en-us/102396",
    appleMusic: "https://support.apple.com/en-us/118399",
    appleTv: "https://support.apple.com/en-us/118398",
    playCancel: "https://support.google.com/googleplay/answer/7018481",
    googleCharges: "https://support.google.com/pay/answer/7644142",
    twitchCancel: "https://help.twitch.tv/s/article/cancelling-subscriptions",
    ilConsumerLaw: "https://www.kolzchut.org.il/he/%D7%91%D7%99%D7%98%D7%95%D7%9C_%D7%A2%D7%A1%D7%A7%D7%94_%D7%9E%D7%AA%D7%9E%D7%A9%D7%9B%D7%AA",
  };
  const APPLE_MANAGE = "https://account.apple.com/account/manage/section/subscriptions";

  const E = (o) =>
    Object.assign(
      {
        via: null,
        ambiguous: false,
        cancelUrl: null,
        cancelEmail: null,
        confirmFrom: [],
        sources: [],
        examples: [],
        verified: false,
        recurring: true, // false = merchant is normally pay-per-use, not a subscription
        note: null,
        match: [],
        ambiguousUnless: null, // regex: if the descriptor does NOT match it, the product is ambiguous
        owner: null, // "Apple" | "Google": first-party product of that intermediary
      },
      o,
    );

  // Order matters: specific entries come before generic ones (e.g. HOT mobile before HOT).
  const CATALOG = [
    // ---------------- Video ----------------
    E({
      id: "netflix", name: "Netflix", nameHe: "נטפליקס", category: "וידאו",
      match: [/ netflix/, / נטפליקס/],
      cancelUrl: "https://www.netflix.com/cancelplan",
      confirmFrom: ["netflix.com"],
      sources: ["https://help.netflix.com/en/node/407", "https://www.netflix.com/cancelplan"],
      examples: [
        { text: "NETFLIX.COM LOS GATOS CA", source: "https://www.brex.com/tools/charge-finder/netflix" },
        { text: "NETFLIX.COM 866-579-7172", source: "https://know-your-charge.pages.dev/charges/netflix-com.html" },
      ],
      verified: true,
    }),
    E({
      id: "youtube-premium", name: "YouTube Premium", nameHe: "YouTube Premium", category: "וידאו", owner: "Google",
      match: [/ youtube/, / יוטיוב/],
      ambiguousUnless: /premium|music|מוזיקה|פרימיום/,
      cancelUrl: "https://www.youtube.com/paid_memberships",
      confirmFrom: ["youtube.com"],
      sources: [
        "https://support.google.com/youtube/answer/9852128",
        "https://support.google.com/googleone/answer/15808277",
      ],
      examples: [{ text: "GOOGLE*YouTube Premium", source: "https://support.google.com/youtube/answer/9971763" }],
      verified: true,
      note: "Google: all YouTube purchases show as GOOGLE*YouTube [service]; without 'Premium/Music' it may be a channel membership or a rental.",
    }),
    E({
      id: "disney-plus", name: "Disney+", nameHe: "דיסני+", category: "וידאו",
      match: [/ disney/, / דיסני/],
      cancelUrl: "https://help.apps.disneyplus.com/il/en/support/tickets/cancelSubscriptionEarly",
      confirmFrom: ["disneyplus.com"],
      sources: ["https://help.apps.disneyplus.com/il/en/support/tickets/cancelSubscriptionEarly"],
      verified: true,
    }),
    E({
      id: "amazon-prime", name: "Amazon Prime / Prime Video", nameHe: "אמזון פריים", category: "וידאו",
      match: [/ (amazon|amzn) prime/, / prime ?video/, / primevideo/, / אמזון פריים/, / פריים וידאו/],
      cancelUrl: "https://www.amazon.com/mm/pipeline/cancellation",
      confirmFrom: ["amazon.com", "primevideo.com"],
      sources: [
        "https://www.amazon.com/gp/help/customer/display.html?nodeId=GTJQ7QZY7QL2HK4Y",
        "https://www.amazon.com/gp/help/customer/display.html?nodeId=GEQ6EJ9T8P2V5BHG",
      ],
      verified: true,
      note: "Plain AMAZON / AMZN Mktp charges are shop purchases and are deliberately not mapped here.",
    }),
    E({
      id: "paramount-plus", name: "Paramount+", nameHe: "Paramount+", category: "וידאו",
      match: [/ paramount/],
      cancelUrl: "https://www.paramountplus.com/account/",
      confirmFrom: ["paramountplus.com"],
      sources: ["https://support.paramountplus.com/s/article/PI-How-do-I-cancel-my-subscription?language=en_US"],
      verified: true,
    }),
    E({
      id: "max", name: "HBO Max", nameHe: "HBO Max", category: "וידאו",
      match: [/ hbo ?max/, / hbo /, / max com /],
      cancelUrl: "https://www.hbomax.com/subscription",
      confirmFrom: ["hbomax.com", "max.com"],
      sources: ["https://help.hbomax.com/us/Answer/Detail/000002526", "https://help.hbomax.com/us/Answer/Detail/000002528"],
      verified: true,
    }),
    E({
      id: "twitch", name: "Twitch", nameHe: "Twitch", category: "וידאו",
      match: [/ twitch/],
      cancelUrl: "https://www.twitch.tv/subscriptions",
      confirmFrom: ["twitch.tv"],
      sources: [SRC.twitchCancel, "https://help.twitch.tv/s/article/purchase-support-faq?language=en_US"],
      verified: true,
    }),

    // ---------------- Music ----------------
    E({
      id: "spotify", name: "Spotify", nameHe: "ספוטיפיי", category: "מוזיקה",
      match: [/ spotify/, / ספוטיפיי?/],
      cancelUrl: "https://www.spotify.com/account/subscription/manage/",
      confirmFrom: ["spotify.com"],
      sources: ["https://support.spotify.com/us/article/cancel-premium"],
      examples: [
        { text: "Spotify P3DB6195CC", source: "https://merchants.letsweel.com/merchants/spotify" },
        { text: "SPOTIFY STOCKHOLM", source: "https://community.spotify.com/t5/Accounts/Surprise-with-foreign-transaction-fee/m-p/1463971" },
        { text: "PAYPAL *SPOTIFY 4029357733", source: "app/engine.js (project's own sample)" },
      ],
      verified: true,
    }),
    E({
      id: "apple-music", name: "Apple Music", nameHe: "Apple Music", category: "מוזיקה", owner: "Apple",
      match: [/ apple ?music/, / אפל מיוזיק/],
      cancelUrl: APPLE_MANAGE,
      confirmFrom: ["apple.com"],
      sources: [SRC.appleMusic, SRC.appleCancel],
      verified: true,
    }),
    E({
      id: "deezer", name: "Deezer", nameHe: "דיזר", category: "מוזיקה",
      match: [/ deezer/, / דיזר/],
      cancelUrl: "https://support.deezer.com/hc/en-gb/articles/214349245-Cancel-Your-Deezer-Subscription",
      confirmFrom: ["deezer.com"],
      sources: ["https://support.deezer.com/hc/en-gb/articles/214349245-Cancel-Your-Deezer-Subscription"],
      verified: true,
    }),
    E({
      id: "tidal", name: "TIDAL", nameHe: "TIDAL", category: "מוזיקה",
      match: [/ tidal/],
      cancelUrl: "https://account.tidal.com/",
      confirmFrom: ["tidal.com"],
      sources: ["https://support.tidal.com/hc/en-us/articles/201314601-Cancel-Tidal-Subscription-or-Trial"],
      verified: true,
    }),
    E({
      id: "audible", name: "Audible", nameHe: "Audible", category: "מוזיקה",
      match: [/ audible/],
      cancelUrl: "https://www.audible.com/account/membership/cancel/show-offers",
      confirmFrom: ["audible.com"],
      sources: ["https://help.audible.com/s/article/cancel-membership?language=en_US"],
      verified: true,
    }),

    // ---------------- Apple / Google first-party ----------------
    E({
      id: "icloud", name: "iCloud+", nameHe: "iCloud+", category: "ענן", owner: "Apple",
      match: [/ icloud/, / איי ?קלאוד/],
      cancelUrl: APPLE_MANAGE,
      confirmFrom: ["apple.com"],
      sources: [SRC.appleCancel],
      verified: true,
    }),
    E({
      id: "apple-tv", name: "Apple TV+", nameHe: "Apple TV+", category: "וידאו", owner: "Apple",
      match: [/ apple ?tv/],
      cancelUrl: APPLE_MANAGE,
      confirmFrom: ["apple.com"],
      sources: [SRC.appleTv, SRC.appleCancel],
      verified: true,
    }),
    E({
      id: "google-one", name: "Google One", nameHe: "Google One", category: "ענן", owner: "Google",
      match: [/ google ?one/, / google storage/, / גוגל וואן/],
      cancelUrl: "https://one.google.com/",
      confirmFrom: ["google.com"],
      sources: ["https://support.google.com/googleone/answer/9056360?hl=en"],
      verified: true,
      note: "Google One help: go to one.google.com > Settings > Cancel membership.",
    }),

    // ---------------- Software / AI ----------------
    E({
      id: "microsoft-365", name: "Microsoft 365", nameHe: "מיקרוסופט 365", category: "תוכנה",
      match: [/ (microsoft|msft) ?365/, / office ?365/, / microsoft office/, / מיקרוסופט 365/],
      cancelUrl: "https://account.microsoft.com/services/microsoft365",
      confirmFrom: ["microsoft.com"],
      sources: ["https://support.microsoft.com/en-us/accounts-billing/subscriptions/cancel-a-microsoft-365-subscription"],
      verified: true,
    }),
    E({
      id: "adobe", name: "Adobe", nameHe: "אדובי", category: "תוכנה",
      match: [/ adobe/, / אדובי/],
      cancelUrl: "https://account.adobe.com/plans",
      confirmFrom: ["adobe.com"],
      sources: ["https://helpx.adobe.com/account/individual/subscriptions-and-plans/renewals-and-cancellations/cancel-adobe-subscription.html"],
      verified: true,
      note: "Annual plans paid monthly carry an early-termination fee after 14 days (Adobe cancellation-terms page).",
    }),
    E({
      id: "canva", name: "Canva", nameHe: "קנבה", category: "תוכנה",
      match: [/ canva/, / קנבה/],
      cancelUrl: "https://www.canva.com/help/cancel-canva-plan/",
      confirmFrom: ["canva.com"],
      sources: ["https://www.canva.com/help/cancel-canva-plan"],
      verified: true,
    }),
    E({
      id: "dropbox", name: "Dropbox", nameHe: "Dropbox", category: "ענן",
      match: [/ dropbox/],
      cancelUrl: "https://help.dropbox.com/billing/cancel-subscription",
      confirmFrom: ["dropbox.com"],
      sources: ["https://help.dropbox.com/billing/cancel-subscription"],
      verified: true,
    }),
    E({
      id: "openai", name: "ChatGPT (OpenAI)", nameHe: "ChatGPT", category: "תוכנה",
      match: [/ openai/, / chatgpt/, / צ ?אט ?ג ?י ?פי ?טי/],
      cancelUrl: "https://help.openai.com/en/articles/7232927-canceling-your-chatgpt-subscription",
      confirmFrom: ["openai.com"],
      sources: ["https://help.openai.com/en/articles/7232927-canceling-your-chatgpt-subscription"],
      examples: [{ text: "OPENAI *CHATGPT SUBSCR", source: "https://bank-charge-explainer.vercel.app/descriptor/openai-chatgpt-subscription" }],
      verified: true,
    }),
    E({
      id: "anthropic", name: "Claude (Anthropic)", nameHe: "Claude", category: "תוכנה",
      match: [/ anthropic/, / claude (ai|com|pro|max|subscription)/, /^ claude $/, / קלוד/],
      cancelUrl: "https://claude.ai/settings/billing",
      confirmFrom: ["anthropic.com"],
      sources: ["https://support.claude.com/en/articles/8325617-cancel-your-pro-max-or-ultra-subscription"],
      verified: true,
    }),
    E({
      id: "midjourney", name: "Midjourney", nameHe: "Midjourney", category: "תוכנה",
      match: [/ midjourney/],
      cancelUrl: "https://midjourney.com/account",
      confirmFrom: ["midjourney.com"],
      sources: ["https://docs.midjourney.com/hc/en-us/articles/25384024738573-Canceling-Your-Subscription"],
      verified: true,
    }),
    E({
      id: "notion", name: "Notion", nameHe: "Notion", category: "תוכנה",
      match: [/ notion (so|com|labs)/, /^ notion /],
      cancelUrl: "https://www.notion.com/help/upgrade-or-downgrade-your-plan",
      confirmFrom: ["notion.so", "notion.com"],
      sources: ["https://www.notion.com/help/upgrade-or-downgrade-your-plan"],
      verified: true,
      note: "Notion help: Settings > Billing > Change plan.",
    }),
    E({
      id: "zoom", name: "Zoom", nameHe: "זום", category: "תקשורת",
      match: [/ zoom (us|com|video|communications)/, /^ zoom /],
      cancelUrl: "https://zoom.us/billing",
      confirmFrom: ["zoom.us", "zoom.com"],
      sources: ["https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0066687"],
      verified: true,
    }),
    E({
      id: "linkedin-premium", name: "LinkedIn Premium", nameHe: "LinkedIn Premium", category: "אחר",
      match: [/ linkedin/, / לינקדאין/],
      cancelUrl: "https://www.linkedin.com/help/linkedin/answer/a545578",
      confirmFrom: ["linkedin.com"],
      sources: ["https://www.linkedin.com/help/linkedin/answer/a545578"],
      verified: true,
    }),
    E({
      id: "duolingo", name: "Super Duolingo", nameHe: "דואולינגו", category: "אחר",
      match: [/ duolingo/, / דואולינגו/],
      cancelUrl: "https://www.duolingo.com/help/cancel-my-super-duolingo-subscription",
      confirmFrom: ["duolingo.com"],
      sources: ["https://www.duolingo.com/help/cancel-my-super-duolingo-subscription"],
      verified: true,
    }),
    E({
      id: "patreon", name: "Patreon", nameHe: "Patreon", category: "אחר",
      match: [/ patreon/],
      cancelUrl: "https://www.patreon.com/settings/memberships",
      confirmFrom: ["patreon.com"],
      sources: ["https://support.patreon.com/hc/en-us/articles/360005502572-How-to-cancel-your-membership"],
      verified: true,
    }),
    E({
      id: "nordvpn", name: "NordVPN", nameHe: "NordVPN", category: "תוכנה",
      match: [/ nord ?vpn/, / nord ?account/],
      cancelUrl: "https://my.nordaccount.com/",
      confirmFrom: ["nordvpn.com", "nordaccount.com"],
      sources: ["https://support.nordvpn.com/hc/en-us/articles/19556844985489-How-to-cancel-auto-renewal-for-your-NordVPN-subscription"],
      verified: true,
    }),
    E({
      id: "expressvpn", name: "ExpressVPN", nameHe: "ExpressVPN", category: "תוכנה",
      match: [/ express ?vpn/],
      cancelUrl: "https://portal.expressvpn.com/my-subscription",
      confirmFrom: ["expressvpn.com"],
      sources: ["https://www.expressvpn.com/support/manage-account/cancel-expressvpn-subscription/"],
      verified: true,
    }),
    E({
      id: "surfshark", name: "Surfshark", nameHe: "Surfshark", category: "תוכנה",
      match: [/ surfshark/],
      cancelUrl: "https://my.surfshark.com/account/subscription/payments",
      confirmFrom: ["surfshark.com"],
      sources: ["https://support.surfshark.com/hc/en-us/articles/360003069694-How-to-cancel-auto-renewal-for-your-Surfshark-subscription"],
      verified: true,
    }),

    // ---------------- Games ----------------
    E({
      id: "xbox-game-pass", name: "Xbox Game Pass", nameHe: "Xbox Game Pass", category: "משחקים",
      match: [/ xbox/, / game ?pass/],
      ambiguousUnless: /game ?pass|ultimate|live gold/,
      cancelUrl: "https://account.microsoft.com/services",
      confirmFrom: ["microsoft.com", "xbox.com"],
      sources: [
        "https://support.xbox.com/en-US/help/subscriptions-billing/manage-subscriptions/cancel-recurring-billing-or-subscription",
        "http://www.xbox.com/en-US/subscriptionterms",
      ],
      verified: true,
    }),
    E({
      id: "playstation-plus", name: "PlayStation Plus", nameHe: "PlayStation Plus", category: "משחקים",
      match: [/ playstation/, / sony interactive/, / psn /, / ps ?plus/, / פלייסטיישן/],
      ambiguousUnless: /plus|ps ?plus/,
      cancelUrl: "https://www.playstation.com/acct/management",
      confirmFrom: ["playstation.com"],
      sources: ["https://www.playstation.com/en-us/support/subscriptions/cancel-playstation-plus"],
      verified: true,
    }),
    E({
      id: "nintendo", name: "Nintendo Switch Online", nameHe: "נינטנדו", category: "משחקים",
      match: [/ nintendo/, / נינטנדו/],
      ambiguousUnless: /online|nso/,
      cancelUrl: "https://accounts.nintendo.com/portal",
      confirmFrom: ["nintendo.com", "nintendo.net"],
      sources: ["https://en-americas-support.nintendo.com/app/answers/detail/a_id/41196/~/how-to-cancel-a-nintendo-switch-online-membership-or-adjust-auto-renewal"],
      verified: true,
      note: "Auto-renewal must be turned off at least 48 hours before expiry (Nintendo).",
    }),
    E({
      id: "discord-nitro", name: "Discord Nitro", nameHe: "Discord Nitro", category: "משחקים",
      match: [/ discord/],
      cancelUrl: "https://support.discord.com/hc/en-us/articles/19580873036695-How-to-Cancel-your-Nitro-Subscription",
      confirmFrom: ["discord.com"],
      sources: ["https://support.discord.com/hc/en-us/articles/19580873036695-How-to-Cancel-your-Nitro-Subscription"],
      verified: true,
    }),
    E({
      id: "steam", name: "Steam", nameHe: "Steam", category: "משחקים", recurring: false,
      match: [/ steam(games|powered)?( |$)/, / valve /],
      confirmFrom: ["steampowered.com"],
      note: "Steam charges are normally one-off game purchases, not a subscription. No official cancel page looked up.",
    }),

    // ---------------- Dating ----------------
    E({
      id: "tinder", name: "Tinder", nameHe: "טינדר", category: "אחר",
      match: [/ tinder/, / טינדר/],
      cancelUrl: "https://www.help.tinder.com/hc/en-us/articles/115003554466-Cancel-your-subscription",
      confirmFrom: ["tinder.com", "gotinder.com"],
      sources: ["https://www.help.tinder.com/hc/en-us/articles/115003554466-Cancel-your-subscription"],
      verified: true,
    }),
    E({
      id: "bumble", name: "Bumble", nameHe: "באמבל", category: "אחר",
      match: [/ bumble/],
      cancelUrl: "https://support.bumble.com/hc/en-us/articles/28534541366045-Canceling-subscriptions",
      confirmFrom: ["bumble.com"],
      sources: ["https://support.bumble.com/hc/en-us/articles/28534541366045-Canceling-subscriptions"],
      verified: true,
    }),

    // ---------------- Delivery / transport ----------------
    E({
      id: "wolt-plus", name: "Wolt+", nameHe: "וולט+", category: "אחר",
      match: [/ wolt plus/, / וולט plus/, / וולט פלוס/],
      cancelUrl: "https://wolt.com/en/subscription",
      cancelEmail: "wolt@support.co.il",
      confirmFrom: ["wolt.com"],
      sources: ["https://explore.wolt.com/en/isr/woltplus-terms"],
      verified: true,
      note: "Israeli Wolt+ terms §3.1 list in-app cancel, chat, e-mail and registered mail; refund is fee minus savings used.",
    }),
    E({
      id: "wolt", name: "Wolt", nameHe: "וולט", category: "אחר", recurring: false,
      match: [/ wolt/, / וולט/],
      confirmFrom: ["wolt.com"],
      note: "Plain Wolt charges are food orders, not a subscription.",
    }),
    E({
      id: "uber-one", name: "Uber One", nameHe: "Uber One", category: "תחבורה",
      match: [/ uber one/, / אובר וואן/],
      confirmFrom: ["uber.com"],
      sources: ["https://www.uber.com/legal/subscriptions/renewable-passes-terms/us-en"],
      note: "Uber's terms say cancel in the app: Uber One > Manage Membership > End Membership. No official web cancel URL found.",
    }),
    E({
      id: "gett", name: "Gett", nameHe: "גט", category: "תחבורה", recurring: false,
      match: [/ gett/, / גט טקסי/],
      confirmFrom: ["gett.com"],
      note: "Taxi rides, not a subscription. Official cancel page not looked up.",
    }),
    E({
      id: "10bis", name: "10bis", nameHe: "תן ביס", category: "אחר", recurring: false,
      match: [/ 10 ?bis/, / תן ?ביס/, / 10 ?ביס/],
      confirmFrom: ["10bis.co.il"],
      note: "Meal-card charges, not a subscription.",
    }),
    E({
      id: "pango", name: "Pango", nameHe: "פנגו", category: "תחבורה",
      match: [/ pango/, / פנגו/],
      cancelUrl: "https://www.pango.co.il/remove-subscriptions/",
      cancelEmail: "support@pango.co.il",
      confirmFrom: ["pango.co.il"],
      sources: ["https://www.pango.co.il/remove-subscriptions/", "https://www.pango.co.il/filestock/file/1768146381859-0.pdf"],
      verified: true,
      note: "Pango terms §20.3: *4500, contact form, support@pango.co.il or registered mail; service cancelled within 3 business days.",
    }),
    E({
      id: "cellopark", name: "Cello (Cellopark)", nameHe: "סלופארק", category: "תחבורה",
      match: [/ cello ?park/, / סלו ?פארק/, /^ cello /],
      confirmFrom: ["cellopark.co.il"],
      examples: [{ text: "Cello (formerly Cellopark)", source: "https://apps.apple.com/us/app/-/id499993633" }],
      note: "Official cancellation channel not found in search. Israel's Consumer Protection Authority has a pending fine over unhandled cancellations (poenta.co.il, 2026).",
      sources: ["https://www.poenta.co.il/article/cellopark-fee/"],
    }),

    // ---------------- Israeli TV ----------------
    E({
      id: "sting-tv", name: "STINGTV", nameHe: "סטינג", category: "וידאו",
      match: [/ sting ?(tv|plus)/, / סטינג/],
      confirmFrom: ["stingtv.co.il"],
      sources: ["https://sherutplus.com/cancel/sting-tv", "https://www.yes.co.il/general/terms-application-yes"],
      note: "STINGTV is operated by yes (yes app terms). Third-party guide lists help@stingtv.co.il and *2080 — not confirmed on an official page.",
    }),
    E({
      id: "yes", name: "yes", nameHe: "יס", category: "וידאו",
      match: [/ (yes|יס)( |$)/, / dbs satellite/, / די בי אס/],
      cancelUrl: "https://www.yes.co.il/public-opt-out",
      cancelEmail: "info@yestv.co.il",
      confirmFrom: ["yes.co.il", "yestv.co.il"],
      sources: ["https://www.yes.co.il/public-opt-out"],
      verified: true,
    }),
    E({
      id: "next-tv", name: "NEXT TV", nameHe: "נקסט TV", category: "וידאו",
      match: [/ next ?tv/, / נקסט ?(tv|טי ?וי)/],
      sources: ["https://www.kamaze.co.il/Companies/81974/NEXT-TV/disconnect-service", "https://www.mako.co.il/finances-consumer/Article-5c219a28ed12871026.htm"],
      note: "No official cancellation page found. Mako reports HOT customers were enrolled in NEXT TV through promotions.",
    }),
    E({
      id: "cellcom-tv", name: "Cellcom tv", nameHe: "סלקום TV", category: "וידאו",
      match: [/ cellcom ?tv/, / סלקום ?(tv|טי ?וי)/],
      cancelUrl: "https://cellcom.co.il/production/Private/contact_us/ombudsman2/",
      confirmFrom: ["cellcom.co.il"],
      sources: ["https://sherutplus.com/cellcom", "https://www.kamazeole.co.il/cancel/cellcom"],
      note: "cellcom.co.il could not be opened from this environment; URL is the official-domain page quoted by two independent guides. Guides list Request@cellcom.co.il (unconfirmed).",
    }),
    E({
      id: "partner-tv", name: "Partner tv", nameHe: "פרטנר TV", category: "וידאו",
      match: [/ partner ?tv/, / פרטנר ?(tv|טי ?וי)/],
      cancelUrl: "https://www.partner.co.il/n/miniapps/cancellationservices",
      confirmFrom: ["partner.co.il"],
      sources: ["https://www.partner.co.il/n/miniapps/cancellationservices"],
      verified: true,
      note: "Partner's page gives a dedicated Partner tv fax and the home-internet e-mail pniya@service.partner.co.il.",
    }),

    // ---------------- Israeli telecom ----------------
    E({
      id: "hot-mobile", name: "HOT mobile", nameHe: "הוט מובייל", category: "תקשורת",
      match: [/ hot ?mobile/, / הוט ?מובייל/],
      cancelUrl: "https://www.hotmobile.co.il/ServiceSupport/Pages/cancellation.aspx",
      cancelEmail: "Disconnect@hotmobile.co.il",
      confirmFrom: ["hotmobile.co.il"],
      sources: ["https://www.hotmobile.co.il/ServiceSupport/Pages/cancellation.aspx"],
      verified: true,
    }),
    E({
      id: "hot", name: "HOT", nameHe: "הוט", category: "וידאו",
      match: [/^ hot( [0-9 ]*)?$/, / hot ?(net|telecom|tv|cable)/, / הוט( |$)/, / הוט ?(נט|טלקום)/],
      cancelUrl: "https://www.hot.net.il/heb/customerservice/info/cancellation",
      cancelEmail: "Customer.Relations@hot.net.il",
      confirmFrom: ["hot.net.il"],
      sources: ["https://www.hot.net.il/heb/customerservice/info/cancellation"],
      verified: true,
    }),
    E({
      id: "cellcom", name: "Cellcom", nameHe: "סלקום", category: "תקשורת",
      match: [/ cellcom/, / סלקום/],
      cancelUrl: "https://cellcom.co.il/production/Private/contact_us/ombudsman2/",
      confirmFrom: ["cellcom.co.il"],
      sources: ["https://sherutplus.com/cellcom", "https://www.kamazeole.co.il/cancel/cellcom"],
      note: "cellcom.co.il could not be opened from this environment; URL quoted by two independent guides. Guides list Request@cellcom.co.il (unconfirmed).",
    }),
    E({
      id: "partner", name: "Partner", nameHe: "פרטנר", category: "תקשורת",
      match: [/ partner (communications|comm|mobile|cellular)/, /^ partner /, / פרטנר/],
      cancelUrl: "https://www.partner.co.il/n/miniapps/cancellationservices",
      cancelEmail: "partner.pniya@service.partner.co.il",
      confirmFrom: ["partner.co.il"],
      sources: ["https://www.partner.co.il/n/miniapps/cancellationservices", "https://www.partner.co.il/u/cancellation"],
      verified: true,
      note: "Cellular e-mail shown; home internet/landline: pniya@service.partner.co.il.",
    }),
    E({
      id: "pelephone", name: "Pelephone", nameHe: "פלאפון", category: "תקשורת",
      match: [/ pele ?phone/, / פלאפון/],
      confirmFrom: ["pelephone.co.il"],
      sources: ["https://www.kamaze.co.il/Companies/81981/Pelephone/disconnect-service"],
      note: "No official pelephone.co.il cancellation page surfaced in search; only third-party guides.",
    }),
    E({
      id: "golan-telecom", name: "Golan Telecom", nameHe: "גולן טלקום", category: "תקשורת",
      match: [/ golan ?telecom/, / גולן ?טלקום/],
      cancelUrl: "https://www.golantelecom.co.il/en/node/80",
      cancelEmail: "nituk@golantelecom.co.il",
      confirmFrom: ["golantelecom.co.il"],
      sources: ["https://www.golantelecom.co.il/en/node/80", "https://protocol.co.il/cancel-communication-services/"],
      verified: true,
      note: "Seen via the search index of the official English page; host not reachable for a direct fetch from this environment.",
    }),
    E({
      id: "bezeq-intl", name: "Bezeq International", nameHe: "בזק בינלאומי", category: "תקשורת",
      match: [/ bezeq ?int/, / בזק ?בינ ?לאומי/, / בזק בינל/],
      sources: ["https://www.kamaze.co.il/Companies/81985/Bezeq-International/disconnect-service"],
      note: "Only third-party guides found.",
    }),
    E({
      id: "bezeq", name: "Bezeq", nameHe: "בזק", category: "תקשורת",
      match: [/ bezeq/, / בזק/],
      confirmFrom: ["bezeq.co.il"],
      sources: ["https://www.kamaze.co.il/Companies/81993/Bezeq/disconnect-service", "https://protocol.co.il/cancel-communication-services/"],
      note: "No official bezeq.co.il page surfaced; third-party lists give bezeq_cust_serv@bezeq.co.il (unconfirmed).",
    }),
    E({
      id: "012", name: "012 (Partner / Xfone)", nameHe: "012", category: "תקשורת",
      match: [/^ 012 /, / 012 (smile|סמייל|mobile|מובייל|telecom|טלקום)/, / xfone/, / אקספון/],
      note: "Not researched to an official page.",
    }),
    E({
      id: "019", name: "019 Mobile", nameHe: "019", category: "תקשורת",
      match: [/^ 019 /, / 019 (mobile|מובייל|telecom|תקשורת)/],
      note: "Not researched to an official page.",
    }),

    // ---------------- Israeli news ----------------
    E({
      id: "themarker", name: "TheMarker", nameHe: "דה מרקר", category: "חדשות",
      match: [/ the ?marker/, / דה ?מרקר/],
      cancelUrl: "https://www.themarker.com/account/cancellation",
      confirmFrom: ["themarker.com", "haaretz.co.il"],
      sources: ["https://themarker.com/"],
      verified: true,
      note: "Link 'ביטול מינוי דיגיטלי' in the official site footer.",
    }),
    E({
      id: "haaretz", name: "Haaretz", nameHe: "הארץ", category: "חדשות",
      match: [/ haaretz/, / הארץ/],
      cancelUrl: "https://www.haaretz.co.il/account/cancellation",
      confirmFrom: ["haaretz.co.il", "haaretz.com"],
      sources: ["https://www.haaretz.com/contact-us", "https://sherutplus.com/cancel/haaretz", "https://sherut-kal.co.il/org/haaretz/bitul"],
      note: "Same /account/cancellation path is linked on haaretz.com (English, official); Hebrew-site URL and digital-support@haaretz.co.il come from third-party guides. English edition e-mail Digital-English@haaretz.co.il is in haaretz.com terms.",
    }),
    E({
      id: "ynet-plus", name: "ynet+", nameHe: "ynet+", category: "חדשות",
      match: [/ ynet/, / ידיעות/, / וו?יי?נט( |$)/],
      cancelUrl: "https://premium.ynet.co.il/Web/Manage/Main",
      cancelEmail: "support.plus@ynet.co.il",
      confirmFrom: ["ynet.co.il"],
      sources: ["https://premium.ynet.co.il/web/static/QuestionsAndAnswers"],
      verified: true,
    }),
    E({
      id: "globes", name: "Globes", nameHe: "גלובס", category: "חדשות",
      match: [/ globes/, / גלובס/],
      confirmFrom: ["globes.co.il"],
      sources: ["https://www.globes.co.il/news/home.aspx?fid=11128"],
      note: "Official FAQ only gives customer service *5988; no written cancellation page found.",
    }),
    E({
      id: "calcalist", name: "Calcalist", nameHe: "כלכליסט", category: "חדשות",
      match: [/ calcalist/, / כלכליסט/],
      confirmFrom: ["calcalist.co.il"],
      sources: ["https://www.calcalist.co.il/subs/purchase"],
      note: "Purchase page says 'cancel any time per terms of use'; the cancellation procedure itself was not found.",
    }),
    E({
      id: "walla", name: "Walla", nameHe: "וואלה", category: "חדשות",
      match: [/ walla/, / וו?אלה( |$)/],
      confirmFrom: ["walla.co.il"],
      note: "Not researched to an official page.",
    }),
    E({
      id: "sport5", name: "Sport5", nameHe: "ספורט 5", category: "חדשות",
      match: [/ sport ?5/, / ספורט ?5/],
      confirmFrom: ["sport5.co.il"],
      note: "Not researched to an official page.",
    }),
    E({
      id: "one", name: "ONE", nameHe: "וואן", category: "חדשות",
      match: [/ one co il/, /^ one $/, / וואן( |$)/],
      confirmFrom: ["one.co.il"],
      note: "Not researched to an official page.",
    }),

    // ---------------- Fitness ----------------
    E({
      id: "holmes-place", name: "Holmes Place", nameHe: "הולמס פלייס", category: "כושר",
      match: [/ holmes ?place/, / הולמס ?פלייס/],
      confirmFrom: ["holmesplace.co.il"],
      sources: ["https://customer-service.co.il/%D7%A9%D7%99%D7%A8%D7%95%D7%AA-%D7%9C%D7%A7%D7%95%D7%97%D7%95%D7%AA-%D7%94%D7%95%D7%9C%D7%9E%D7%A1-%D7%A4%D7%9C%D7%99%D7%99%D7%A1-%D7%92%D7%95-%D7%90%D7%A7%D7%98%D7%99%D7%91-holmes-place-go-acti", "https://meiri.co/en/blog/gym-membership-cancellation"],
      note: "Third-party guide gives service@holmesplace.co.il and one month's written notice — unconfirmed. Israeli law: gym cancellation in writing, effective end of one month (meiri.co).",
    }),
    E({
      id: "go-active", name: "Go Active", nameHe: "גו אקטיב", category: "כושר",
      match: [/ go ?active/, / גו ?אקטיב/],
      note: "Holmes Place group brand; official cancellation channel not found.",
      sources: ["https://fitil.app/blog/gym-membership-price-israel-2026"],
    }),
    E({
      id: "space-gym", name: "Space", nameHe: "ספייס", category: "כושר",
      match: [/^ (space|ספייס)( |$)/, / space (fitness|gym)/, / ספייס (כושר|פיטנס)/],
      note: "Price guide says cancellation via customer service with 30 days' notice — not confirmed on an official page.",
      sources: ["https://fitil.app/blog/gym-membership-price-israel-2026"],
    }),

    // ---------------- Billing intermediaries (generic) ----------------
    E({
      id: "apple", name: "Apple (apple.com/bill)", nameHe: "אפל", category: "אחר", via: "Apple", ambiguous: true,
      match: [/ apple com bill/, / itunes com bill/, / apl itunes/, / apple services/, /^ itunes /],
      cancelUrl: APPLE_MANAGE,
      confirmFrom: ["apple.com"],
      sources: [SRC.appleBill, SRC.appleBill2, SRC.appleCancel],
      examples: [
        { text: "apple.com/bill", source: SRC.appleCard },
        { text: "itunes.com/bill", source: SRC.appleCard },
      ],
      verified: true,
      note: "Apple groups several purchases/subscriptions into one charge; see reportaproblem.apple.com to learn which product it is.",
    }),
    E({
      id: "google-play", name: "Google Play", nameHe: "Google Play", category: "אחר", via: "Google Play", ambiguous: true,
      match: [/ google ?play/, /^ google /],
      cancelUrl: "https://play.google.com/store/account/subscriptions",
      confirmFrom: ["google.com"],
      sources: [SRC.playCancel, SRC.twitchCancel, SRC.googleCharges],
      verified: true,
    }),
    E({
      id: "paypal", name: "PayPal (automatic payment)", nameHe: "PayPal", category: "אחר", via: "PayPal", ambiguous: true,
      match: [/^ (paypal|pp) /],
      cancelUrl: "https://www.paypal.com/myaccount/autopay/",
      confirmFrom: ["paypal.com"],
      sources: ["https://www.paypal.com/us/cshelp/article/what-is-an-automatic-payment-and-how-do-i-update-or-cancel-one-HELP240"],
      verified: false,
      note: "PayPal help: Settings > Payments > Automatic payments > Cancel. The autopay URL itself was not shown in the source, hence verified:false.",
    }),
  ];

  // ---------- normalisation ----------
  const norm = (s) =>
    " " +
    String(s || "")
      .normalize("NFKC")
      .toLowerCase()
      .replace(/\+/g, " plus ")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim() +
    " ";

  // Charges that look like a brand but are shop purchases / unrelated businesses.
  const EXCLUDE = [
    / (yes|יס) planet /, / יס פלאנט/, // cinema chain
    / apple (store|online store|retail)/, // hardware purchase
    / google ?(ads|adwords|cloud)/,
    / hotel/,
  ];
  // After an intermediary prefix: marketplaces / one-off shops -> not a subscription.
  const SHOPS = / (ebay|aliexpress|alibaba|amazon|amzn|etsy|temu|shein|wish|airbnb|booking)( |$)/;

  const ENTRY = new Map(CATALOG.map((e) => [e.id, e]));
  const PUBLIC_KEYS = ["id", "name", "nameHe", "category", "via", "ambiguous", "cancelUrl", "cancelEmail", "confirmFrom", "sources", "examples", "verified", "recurring", "note"];
  const publicView = (e, extra) => {
    const o = {};
    for (const k of PUBLIC_KEYS) o[k] = Array.isArray(e[k]) ? e[k].slice() : e[k];
    return Object.assign(o, extra || {});
  };

  const GENERIC = new Set(["apple", "google-play", "paypal"]);
  function findEntry(p) {
    for (const e of CATALOG) {
      if (GENERIC.has(e.id)) continue;
      if (e.match.some((re) => re.test(p))) return e;
    }
    return null;
  }
  const isAmbiguous = (e, p) => !!(e.ambiguousUnless && !e.ambiguousUnless.test(p));

  // Strip processor noise that is not a reseller (Square, Stripe-ish "TST*", "DM*", "SP *").
  const stripNoise = (p) => p.replace(/^ (sq|tst|sp|dm)(?= )/, "");

  /**
   * identify("PAYPAL *SPOTIFY 4029357733") -> { id:"spotify", via:"PayPal", ... }
   * identify("APPLE.COM/BILL") -> { id:"apple", via:"Apple", ambiguous:true, ... }
   * Returns null for unknown descriptors and for shop purchases.
   */
  function identify(descriptor) {
    let p = norm(descriptor);
    if (p.trim() === "") return null;
    if (EXCLUDE.some((re) => re.test(p))) return null;
    p = stripNoise(p);

    // PayPal
    let m = p.match(/^ (paypal|pp) (.*)$/);
    if (m) {
      const rest = " " + m[2];
      const e = findEntry(rest);
      if (e) return publicView(e, { via: "PayPal", ambiguous: isAmbiguous(e, rest) });
      if (SHOPS.test(rest)) return null;
      return publicView(ENTRY.get("paypal"));
    }

    // Apple billing
    m = p.match(/^(.*?) (apple com bill|itunes com bill|apl itunes com bill|apl itunes|apple services)(.*)$/);
    if (m || / apple com bill | itunes com bill /.test(p)) {
      const rest = " " + ((m && (m[1] + " " + m[3])) || p).trim() + " ";
      const e = findEntry(rest);
      if (e) return publicView(e, { via: e.owner === "Apple" ? null : "Apple", ambiguous: isAmbiguous(e, rest) });
      return publicView(ENTRY.get("apple"));
    }

    // Google billing: "GOOGLE *YouTubePremium", "GOOGLE *Tinder", "GOOGLE *Google One"
    m = p.match(/^ google (?:play )?(.*)$/);
    if (m) {
      const rest = " " + m[1];
      const own = findEntry(p);
      const e = own && own.owner === "Google" ? own : findEntry(rest);
      if (e) return publicView(e, { via: e.owner === "Google" ? null : "Google Play", ambiguous: isAmbiguous(e, p) });
      return publicView(ENTRY.get("google-play"));
    }

    const e = findEntry(p);
    if (e) return publicView(e, { ambiguous: e.ambiguous || isAmbiguous(e, p) });
    for (const id of GENERIC) {
      const g = ENTRY.get(id);
      if (g.match.some((re) => re.test(p))) return publicView(g);
    }
    return null;
  }

  /** Sender domains whose e-mails can confirm a cancellation/renewal for this catalog id. */
  function confirmDomainsFor(id) {
    const e = ENTRY.get(id);
    return e ? e.confirmFrom.slice() : [];
  }

  root.Merchants = { identify, confirmDomainsFor, CATALOG, normalize: norm };
  if (typeof module !== "undefined") module.exports = root.Merchants;
})(typeof window !== "undefined" ? window : globalThis);
