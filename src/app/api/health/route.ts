export function GET() {
  return Response.json({ status: "ok", app: "elfmo-decision-lab" }, { headers: { "Cache-Control": "no-store" } });
}
