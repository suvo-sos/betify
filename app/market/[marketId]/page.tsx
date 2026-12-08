import MarketDetail from "@/components/market-detail";

/**
 * /market/[marketId] — one market, full detail: the question, the
 * rules, the real volume (0 when nobody traded — shown as $0, never
 * invented), the agent's verification, the event timeline, and the
 * bets so far. Linked from the Predictions cards.
 */
export default async function MarketPage({
  params,
}: {
  params: Promise<{ marketId: string }>;
}) {
  const { marketId } = await params;
  return <MarketDetail marketId={marketId} />;
}
