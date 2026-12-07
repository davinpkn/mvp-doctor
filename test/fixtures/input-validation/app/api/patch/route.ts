export async function PATCH(request: Request) {
  const body = await request.json();
  await saveOrder(body);
  return Response.json({ ok: true });
}
