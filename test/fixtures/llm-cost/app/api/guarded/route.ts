import { limiter } from "../../../lib/limiter";

export async function POST(request: Request) {
  await limiter.limit(request);
  const result = await client.responses.create(
    { model: "gpt-4o-mini", input: "hi", max_output_tokens: 200 },
    { timeout: 10_000 },
  );
  return Response.json(result);
}
