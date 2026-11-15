import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { FraudRisk } from "@/lib/fraud-risk.functions";

const label = { low: "Low risk", medium: "Medium risk", high: "High risk" } as const;

export function FraudRiskBadge({ risk }: { risk?: FraudRisk }) {
  const level = risk?.level ?? "low";
  const pct = (n: number) => (risk && risk.total ? `${((n / risk.total) * 100).toFixed(1)}%` : "0%");
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="mt-1 block">
          <Badge variant={level === "high" ? "destructive" : level === "medium" ? "secondary" : "outline"} className="whitespace-nowrap">
            {label[level]}
          </Badge>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-64 text-xs">
        <p className="mb-2 font-medium">Traffic audit · last 30 days</p>
        {!risk ? (
          <p className="text-muted-foreground">No SmartLink traffic recorded.</p>
        ) : (
          <dl className="grid grid-cols-2 gap-1">
            <dt className="text-muted-foreground">Total clicks</dt><dd className="text-right font-mono">{risk.total}</dd>
            <dt className="text-muted-foreground">Unique visitors</dt><dd className="text-right font-mono">{risk.uniqueVisitors}</dd>
            <dt className="text-muted-foreground">Proxy / VPN blocked</dt><dd className="text-right font-mono">{risk.proxy} ({pct(risk.proxy)})</dd>
            <dt className="text-muted-foreground">Bots blocked</dt><dd className="text-right font-mono">{risk.bot} ({pct(risk.bot)})</dd>
            <dt className="text-muted-foreground">Rate limited</dt><dd className="text-right font-mono">{risk.rateLimited}</dd>
            <dt className="text-muted-foreground">Top GEO</dt><dd className="text-right">{risk.topCountries.join(", ") || "—"}</dd>
          </dl>
        )}
      </PopoverContent>
    </Popover>
  );
}
