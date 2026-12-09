import StockDetailPage from "../../components/v2/StockDetailPage";

export default async function StockRoute({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <StockDetailPage code={decodeURIComponent(code)} />;
}
