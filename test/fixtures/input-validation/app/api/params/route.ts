export async function POST(request: Request) {
  const body = await request.json();
  const id = orderIdSchema.parse(params.id);
  return Response.json({ id, body });
}
