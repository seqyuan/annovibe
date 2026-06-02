export function GET() {
  return new Response(null, {
    status: 307,
    headers: {
      Location: "/icon.svg",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
