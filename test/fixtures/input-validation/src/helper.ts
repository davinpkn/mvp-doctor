const reader = {
  async load(context: { request: { json(): Promise<unknown> } }) {
    const body = await context.request.json();
    return body;
  },
};

export { reader };
