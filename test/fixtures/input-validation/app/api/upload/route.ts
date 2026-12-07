export async function POST(request: Request) {
  const form = await request.formData();
  return Response.json({ fields: [...form.keys()] });
}
