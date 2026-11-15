// Lightweight, free traffic shield for SmartLink redirects.
// Blocks hosting/datacenter/VPN networks and automated browsers before the ad network is reached.

const HOSTING_ASNS = new Set<number>([
  16509, 14618, 8987, // Amazon AWS
  15169, 396982, 19527, // Google Cloud
  8075, 8068, // Microsoft Azure
  14061, // DigitalOcean
  24940, 213230, // Hetzner
  16276, // OVH
  63949, // Linode/Akamai
  20473, // Vultr/Choopa
  12876, // Scaleway
  51167, // Contabo
  45102, 37963, // Alibaba
  132203, 45090, // Tencent
  31898, // Oracle
  36352, // ColoCrossing
  9009, // M247 (VPN)
  60068, 212238, // Datacamp/CDN77 (VPN)
  136787, // TEFINCOM (NordVPN)
  62240, // Clouvider
  53667, // FranTech/BuyVM
  174, // Cogent
  29802, // HIVELOCITY
  46606, // Unified Layer
  55286, // Server Mania
  40021, // Contabo US / NL
  202425, // IP Volume
  206092, // IPXO
  209, // Lumen hosting
  396356, // Latitude.sh
  398101, // GoDaddy
  4224, // Tor-friendly hosting
]);

const HOSTING_ORG = /amazon|aws|google cloud|microsoft|azure|digitalocean|hetzner|ovh|linode|akamai|vultr|choopa|scaleway|contabo|alibaba|tencent|oracle|colocrossing|m247|datacamp|cdn77|nordvpn|expressvpn|surfshark|proton|mullvad|private internet|hosting|host|server|vps|cloud|data ?cent|colo|leaseweb|hivelocity|psychz|quadranet|zenlayer|frantech|buyvm|ipxo|ip volume|packet|equinix/i;

const AUTOMATION_UA = /bot|crawler|spider|headless|phantom|puppeteer|playwright|selenium|webdriver|curl|wget|python|httpclient|okhttp|java\/|go-http|axios|node-fetch|libwww|scrapy|electron/i;

export type ShieldInput = {
  userAgent: string;
  acceptLanguage: string | null;
  accept: string | null;
  asn?: number | null;
  asOrganization?: string | null;
  threatScore?: number | null;
  verifiedBot?: boolean | null;
};

export type ShieldResult = { block: boolean; reason: string | null; userAgentClass: "bot" | "mobile" | "desktop" };

export function inspectTraffic(i: ShieldInput): ShieldResult {
  const ua = i.userAgent || "";
  const uaClass: ShieldResult["userAgentClass"] = AUTOMATION_UA.test(ua) ? "bot" : /mobile|android|iphone|ipad/i.test(ua) ? "mobile" : "desktop";
  if (!ua) return { block: true, reason: "missing_user_agent", userAgentClass: "bot" };
  if (uaClass === "bot" || i.verifiedBot) return { block: true, reason: "automated_user_agent", userAgentClass: "bot" };
  if (i.asn && HOSTING_ASNS.has(i.asn)) return { block: true, reason: "proxy_datacenter", userAgentClass: uaClass };
  if (i.asOrganization && HOSTING_ORG.test(i.asOrganization)) return { block: true, reason: "proxy_datacenter", userAgentClass: uaClass };
  if (typeof i.threatScore === "number" && i.threatScore >= 30) return { block: true, reason: "high_threat_ip", userAgentClass: uaClass };
  // Real browsers always send Accept-Language and an HTML-capable Accept header on navigation.
  if (!i.acceptLanguage) return { block: true, reason: "headless_browser", userAgentClass: "bot" };
  if (i.accept && !/text\/html|\*\/\*/.test(i.accept)) return { block: true, reason: "headless_browser", userAgentClass: "bot" };
  return { block: false, reason: null, userAgentClass: uaClass };
}

export type RiskLevel = "low" | "medium" | "high";

export function riskLevel(total: number, proxy: number, bot: number, rate: number, uniqueRatio: number): RiskLevel {
  if (total < 20) return proxy + bot > 5 ? "medium" : "low";
  const bad = (proxy + bot + rate) / total;
  if (bad >= 0.15 || proxy / total >= 0.08 || uniqueRatio < 0.3) return "high";
  if (bad >= 0.05 || uniqueRatio < 0.6) return "medium";
  return "low";
}
